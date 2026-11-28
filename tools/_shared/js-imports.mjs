//  JS / TS のファイルから、ほかのモジュールを指す文字列（import の参照先）を集める。
//  層の検査（lint refs C6。tools/_shared/refs.mjs の checkLayering）が使う（ADR-0082）。
//
//  行ごとの正規表現では、複数行に分けた import、動的 import、型の位置の import() を見落とす。
//  ここでは字句（コメント、文字列、テンプレート、正規表現、名前、記号）に分け、字句の並びで参照先を見つける:
//    from "x"            import … from / export … from（何行に分かれていてもよい）
//    import "x"          副作用だけの import
//    import("x")         動的 import と、型の位置の import("x")
//    require("x")        CommonJS と import x = require("x")
//  コメントと文字列の中に書いた import は数えない。import() / require() の引数が文字列 1 つでないときは、
//  参照先を spec: null で返す（呼ぶ側が「判定できない」として扱う）。
//
//  構文木は作らない（同梱ツールは依存ゼロ）。字句の区切りを誤りうるのは、JSX の本文に引用符や / を書いた行と、
//  } の直後の正規表現。誤りは、文字列と正規表現を行末で打ち切るので、その行の中に留まる。

export const JS_EXTENSIONS = [".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"];
export const isJsFile = (path) => JS_EXTENSIONS.some((e) => path.endsWith(e));

//  直後の / が、割り算でなく正規表現の始まりになる語
const REGEX_AFTER = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
const ID_START = /[A-Za-z_$\u0080-￿]/;
const ID_PART = /[\w$\u0080-￿]/;

//  字句の列: { t: "id" | "str" | "tpl" | "num" | "re" | "p", v, line }。tpl の v は、${} を含まなければ中身、含めば null。
//  comments に配列を渡すと、読み飛ばしたコメントを { line, text, kind: "line" | "block" } で足す（text は // や /* */ を除いた中身）
export function lex(src, comments = null) {
	const toks = [];
	const n = src.length;
	let i = 0;
	let line = 1;
	const open = []; //  ${ の中を読んでいるテンプレート: { depth, tok }
	const last = () => toks[toks.length - 1] ?? null;

	//  テンプレートの本文を、閉じる ` か ${ まで読む
	const templateText = (tok) => {
		while (i < n) {
			const ch = src[i];
			if (ch === "\\") {
				if (src[i + 1] === "\n") line++;
				i += 2;
			} else if (ch === "`") {
				i++;
				return;
			} else if (ch === "$" && src[i + 1] === "{") {
				tok.v = null;
				open.push({ depth: 0, tok });
				i += 2;
				return;
			} else {
				if (ch === "\n") line++;
				if (tok.v !== null) tok.v += ch;
				i++;
			}
		}
	};

	if (src.startsWith("#!")) while (i < n && src[i] !== "\n") i++;
	while (i < n) {
		const ch = src[i];
		if (ch === "\n") {
			line++;
			i++;
		} else if (ch === " " || ch === "\t" || ch === "\r") i++;
		else if (ch === "/" && src[i + 1] === "/") {
			const start = i;
			while (i < n && src[i] !== "\n") i++;
			comments?.push({ line, text: src.slice(start + 2, i).replace(/\r$/, ""), kind: "line" });
		} else if (ch === "/" && src[i + 1] === "*") {
			const end = src.indexOf("*/", i + 2);
			const stop = end < 0 ? n : end + 2;
			comments?.push({ line, text: src.slice(i + 2, end < 0 ? n : end), kind: "block" });
			for (let k = i; k < stop; k++) if (src[k] === "\n") line++;
			i = stop;
		} else if (ch === '"' || ch === "'") {
			//  文字列は行をまたがない。閉じる引用符より先に行末が来たら、文字列として数えない（JSX の本文の ' など）
			let k = i + 1;
			let v = "";
			while (k < n && src[k] !== ch && src[k] !== "\n") {
				if (src[k] === "\\" && k + 1 < n && src[k + 1] !== "\n") k++;
				v += src[k++];
			}
			if (src[k] === ch) {
				toks.push({ t: "str", v, line });
				i = k + 1;
			} else {
				toks.push({ t: "p", v: ch, line });
				i++;
			}
		} else if (ch === "`") {
			const tok = { t: "tpl", v: "", line };
			toks.push(tok);
			i++;
			templateText(tok);
		} else if (ch === "/") {
			const prev = last();
			const regexHere = prev === null || (prev.t === "p" && ![")", "]", "}"].includes(prev.v)) || (prev.t === "id" && REGEX_AFTER.has(prev.v));
			let k = i + 1;
			let inClass = false;
			let closed = false;
			if (regexHere)
				for (; k < n && src[k] !== "\n"; k++) {
					if (src[k] === "\\") k++;
					else if (src[k] === "[") inClass = true;
					else if (src[k] === "]") inClass = false;
					else if (src[k] === "/" && !inClass) {
						closed = true;
						break;
					}
				}
			if (closed) {
				k++;
				while (k < n && ID_PART.test(src[k])) k++;
				toks.push({ t: "re", v: null, line });
				i = k;
			} else {
				toks.push({ t: "p", v: "/", line });
				i++;
			}
		} else if (ID_START.test(ch)) {
			let k = i + 1;
			while (k < n && ID_PART.test(src[k])) k++;
			toks.push({ t: "id", v: src.slice(i, k), line });
			i = k;
		} else if (ch >= "0" && ch <= "9") {
			let k = i + 1;
			while (k < n && /[\w.]/.test(src[k])) k++;
			toks.push({ t: "num", v: null, line });
			i = k;
		} else {
			const top = open[open.length - 1];
			if (top && ch === "{") top.depth++;
			if (top && ch === "}") {
				if (top.depth === 0) {
					open.pop();
					i++;
					templateText(top.tok);
					continue;
				}
				top.depth--;
			}
			toks.push({ t: "p", v: ch, line });
			i++;
		}
	}
	return toks;
}

//  参照先の一覧: [{ spec: 文字列 | null, line, how: "from" | "import" | "import()" | "require()" }]
export function importsOf(src) {
	const toks = lex(src);
	const out = [];
	const text = (t) => (t && (t.t === "str" || (t.t === "tpl" && t.v !== null)) ? t.v : null);
	const isP = (t, v) => !!t && t.t === "p" && t.v === v;
	for (let k = 0; k < toks.length; k++) {
		const a = toks[k];
		if (a.t !== "id") continue;
		const prev = toks[k - 1];
		const b = toks[k + 1];
		if (isP(prev, ".")) continue; //  obj.import(…)、x.from など
		if (a.v === "from" && b && b.t === "str") out.push({ spec: b.v, line: b.line, how: "from" });
		else if (a.v === "import" && b && b.t === "str") out.push({ spec: b.v, line: b.line, how: "import" });
		else if ((a.v === "import" || a.v === "require") && isP(b, "(")) {
			if (a.v === "require" && prev && prev.t === "id" && prev.v === "function") continue; //  require という名前の関数の定義
			const c = toks[k + 2];
			const d = toks[k + 3];
			const one = text(c) !== null && (isP(d, ")") || isP(d, ","));
			out.push({ spec: one ? text(c) : null, line: a.line, how: `${a.v}()` });
		}
	}
	return out;
}

//  コメントの一覧: [{ line, text, kind }]。文字列・テンプレート・正規表現の中の // や /* は数えない（lint comments が使う。ADR-0084）
export function commentsOf(src) {
	const out = [];
	lex(src, out);
	return out;
}
