import katex from "katex";

interface MathFormulaProps {
  latex: string;
  display?: boolean;
  label?: string;
  ariaLabel?: string;
  className?: string;
}

export function MathFormula({
  latex,
  display = false,
  label,
  ariaLabel,
  className,
}: MathFormulaProps) {
  const html = katex.renderToString(latex, {
    displayMode: display,
    throwOnError: false,
    strict: "ignore",
    trust: false,
  });

  if (!display) {
    return (
      <span
        className={className ? `math-inline ${className}` : "math-inline"}
        aria-label={ariaLabel}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }

  return (
    <div
      className={className ? `math-block ${className}` : "math-block"}
      role="math"
      aria-label={ariaLabel ?? label ?? latex}
    >
      {label && <div className="math-label">{label}</div>}
      <div className="math-scroll" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}
