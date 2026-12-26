import katex from "katex";
import "katex/dist/katex.min.css";

interface FormulaProps {
  children: string;
  block?: boolean;
}

/** Render a KaTeX formula; inline by default, display mode with `block`. */
export function Formula({ children, block = false }: FormulaProps) {
  const html = katex.renderToString(children, {
    displayMode: block,
    throwOnError: false,
    strict: "ignore",
  });
  return block ? (
    <div className="formula-block" dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    <span className="formula-inline" dangerouslySetInnerHTML={{ __html: html }} />
  );
}
