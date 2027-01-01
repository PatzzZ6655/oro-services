import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function existingFile(base) {
  if (existsSync(`${base}.ts`)) return `${base}.ts`;
  if (existsSync(`${base}.tsx`)) return `${base}.tsx`;
  return `${base}.ts`;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "server-only") {
    return { url: pathToFileURL(join(root, "test/stubs/server-only.mjs")).href, shortCircuit: true };
  }

  if (specifier === "next/server" || specifier === "next/cache" || specifier === "next/headers" || specifier === "next/navigation") {
    return nextResolve(`${specifier}.js`, context);
  }

  if (specifier.startsWith("@/")) {
    return nextResolve(pathToFileURL(existingFile(join(root, "src", specifier.slice(2)))).href, context);
  }

  if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    !/\.(?:ts|tsx|js|mjs|json)$/.test(specifier)
  ) {
    const parent = context.parentURL ? dirname(fileURLToPath(context.parentURL)) : root;
    const tsx = join(parent, `${specifier}.tsx`);
    if (!existsSync(join(parent, `${specifier}.ts`)) && existsSync(tsx)) {
      return nextResolve(`${specifier}.tsx`, context);
    }
    return nextResolve(`${specifier}.ts`, context);
  }

  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.endsWith(".tsx")) {
    const filename = fileURLToPath(url);
    const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
      fileName: filename,
    });
    return { format: "module", source: outputText, shortCircuit: true };
  }
  return nextLoad(url, context);
}
