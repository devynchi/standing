import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_ROOT = path.resolve(__dirname, "..");
const SRC_ROOT = path.join(WEB_ROOT, "src");
const TOKENS_JSON_PATH = path.join(SRC_ROOT, "design", "tokens.json");
const TOKENS_CSS_PATH = path.join(SRC_ROOT, "design", "tokens.css");
const EXEMPT_FILES = new Set([
  path.join(SRC_ROOT, "design", "tokens.json"),
  path.join(SRC_ROOT, "design", "tokens.css"),
  path.join(SRC_ROOT, "design", "tokens.ts"),
]);
const ALLOWED_EXTERNAL_VARS = new Set([
  "--font-newsreader",
  "--font-inter",
  "--font-jetbrains-mono",
]);
const MAX_FILES = 500;
const MAX_DEPTH = 12;

function toKebabCase(value) {
  return value.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

function expectedCssVarsFromJson(tokens) {
  const map = new Map();
  for (const [key, val] of Object.entries(tokens.color ?? {})) {
    map.set(`--${toKebabCase(key)}`, String(val));
  }
  for (const [key, val] of Object.entries(tokens.typography ?? {})) {
    if (key.startsWith("font")) {
      map.set(`--${toKebabCase(key)}`, String(val));
    } else if (key.startsWith("size")) {
      map.set(`--text-${toKebabCase(key.slice(4))}`, String(val));
    } else if (key.startsWith("tracking")) {
      map.set(`--tracking-${toKebabCase(key.slice(8))}`, String(val));
    } else if (key.startsWith("leading")) {
      map.set(`--leading-${toKebabCase(key.slice(7))}`, String(val));
    }
  }
  for (const [key, val] of Object.entries(tokens.radius ?? {})) {
    map.set(`--radius-${toKebabCase(key)}`, String(val));
  }
  for (const [key, val] of Object.entries(tokens.space ?? {})) {
    map.set(`--space-${toKebabCase(key)}`, String(val));
  }
  for (const [key, val] of Object.entries(tokens.shadow ?? {})) {
    map.set(`--shadow-${toKebabCase(key)}`, String(val));
  }
  for (const [key, val] of Object.entries(tokens.motion ?? {})) {
    map.set(`--${toKebabCase(key)}`, String(val));
  }
  for (const [key, val] of Object.entries(tokens.layout ?? {})) {
    map.set(`--${toKebabCase(key)}`, String(val));
  }
  return map;
}

function parseRootCssVars(cssContent) {
  const rootMatch = cssContent.match(/:root\s*\{([\s\S]*?)\}/);
  if (!rootMatch) {
    throw new Error("tokens.css is missing a :root block");
  }
  const declared = new Map();
  const varRegex = /(--[a-z0-9-]+)\s*:\s*([^;]+);/g;
  let match = varRegex.exec(rootMatch[1]);
  while (match !== null) {
    declared.set(match[1], match[2].trim());
    match = varRegex.exec(rootMatch[1]);
  }
  return declared;
}

function collectSourceFiles(dir, depth, results) {
  if (depth > MAX_DEPTH) {
    throw new Error(`Exceeded maximum directory traversal depth (${MAX_DEPTH}) at ${dir}`);
  }
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (results.length >= MAX_FILES) {
      throw new Error(`Exceeded maximum scanned file bound (${MAX_FILES})`);
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(fullPath, depth + 1, results);
    } else if (
      entry.isFile() &&
      (entry.name.endsWith(".css") || entry.name.endsWith(".ts") || entry.name.endsWith(".tsx"))
    ) {
      results.push(fullPath);
    }
  }
}

function checkFile(filePath, declaredVars, violations) {
  const relPath = path.relative(WEB_ROOT, filePath);
  const content = fs.readFileSync(filePath, "utf8");
  const lines = content.split("\n");
  const isCss = filePath.endsWith(".css");

  const hexColorCssRegex = /(?:[:\s,(])#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?=[\s;,)\]"']|$)/g;
  const hexColorTsRegex = /["'`]#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})["'`]/g;
  const colorFnRegex = /\b(?:rgba?|hsla?|oklch|oklab)\s*\(/g;
  const varRefRegex = /var\(\s*(--[a-z0-9-]+)/g;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNo = i + 1;

    const hexRegex = isCss ? hexColorCssRegex : hexColorTsRegex;
    hexRegex.lastIndex = 0;
    let hexMatch = hexRegex.exec(line);
    while (hexMatch !== null) {
      violations.push(`${relPath}:${lineNo} hardcoded hex color "${hexMatch[0].trim()}" — use design tokens instead`);
      hexMatch = hexRegex.exec(line);
    }

    colorFnRegex.lastIndex = 0;
    let fnMatch = colorFnRegex.exec(line);
    while (fnMatch !== null) {
      violations.push(`${relPath}:${lineNo} hardcoded color function "${fnMatch[0]}" — use design tokens instead`);
      fnMatch = colorFnRegex.exec(line);
    }

    varRefRegex.lastIndex = 0;
    let varMatch = varRefRegex.exec(line);
    while (varMatch !== null) {
      const varName = varMatch[1];
      if (!declaredVars.has(varName) && !ALLOWED_EXTERNAL_VARS.has(varName)) {
        violations.push(`${relPath}:${lineNo} undefined CSS token "${varName}" — declare in src/design/tokens.json and src/design/tokens.css`);
      }
      varMatch = varRefRegex.exec(line);
    }

    if (isCss) {
      const shadowMatch = line.match(/^\s*box-shadow\s*:\s*([^;]+);/);
      if (shadowMatch) {
        const val = shadowMatch[1].replace(/\s*!important\s*$/, "").trim();
        if (val !== "none" && !/^var\(--shadow-[a-z0-9-]+\)$/.test(val)) {
          violations.push(`${relPath}:${lineNo} non-token box-shadow "${val}" — use var(--shadow-*) or none`);
        }
      }

      const fontMatch = line.match(/^\s*font-family\s*:\s*([^;]+);/);
      if (fontMatch) {
        const val = fontMatch[1].replace(/\s*!important\s*$/, "").trim();
        if (val !== "inherit" && !/^var\(--font-[a-z0-9-]+\)$/.test(val)) {
          violations.push(`${relPath}:${lineNo} non-token font-family "${val}" — use var(--font-*)`);
        }
      }
    }
  }
}

function main() {
  if (!fs.existsSync(TOKENS_JSON_PATH)) {
    throw new Error(`Missing canonical design tokens JSON: ${TOKENS_JSON_PATH}`);
  }
  if (!fs.existsSync(TOKENS_CSS_PATH)) {
    throw new Error(`Missing canonical design tokens CSS: ${TOKENS_CSS_PATH}`);
  }

  const tokensJson = JSON.parse(fs.readFileSync(TOKENS_JSON_PATH, "utf8"));
  const tokensCss = fs.readFileSync(TOKENS_CSS_PATH, "utf8");
  const expectedVars = expectedCssVarsFromJson(tokensJson);
  const declaredVars = parseRootCssVars(tokensCss);

  const violations = [];

  for (const [cssVar, expectedVal] of expectedVars.entries()) {
    const actualVal = declaredVars.get(cssVar);
    if (actualVal === undefined) {
      violations.push(`src/design/tokens.css missing CSS variable "${cssVar}" defined in tokens.json`);
    } else if (actualVal.toLowerCase() !== expectedVal.toLowerCase()) {
      violations.push(`src/design/tokens.css drift on "${cssVar}": expected "${expectedVal}", found "${actualVal}"`);
    }
  }

  const files = [];
  collectSourceFiles(SRC_ROOT, 0, files);

  for (const filePath of files) {
    if (EXEMPT_FILES.has(filePath)) {
      continue;
    }
    checkFile(filePath, declaredVars, violations);
  }

  if (violations.length > 0) {
    process.stderr.write(`Design token check failed with ${violations.length} violation(s):\n`);
    for (const violation of violations) {
      process.stderr.write(`  - ${violation}\n`);
    }
    process.exit(1);
  }

  process.stdout.write(
    `Design token check passed (${declaredVars.size} tokens verified across ${files.length - EXEMPT_FILES.size} source files).\n`
  );
}

main();
