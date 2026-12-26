"""Inventory source definitions. An inventory row does not imply a passing test.

Needs tree-sitter plus tree-sitter-{bash,javascript,rust} on PYTHONPATH and web TypeScript installed.
Run from the repo root. Optional argument is coverage.py JSON.
"""

import ast
import csv
import json
import subprocess
import sys
from pathlib import Path

import tree_sitter_bash as bash
import tree_sitter_javascript as js
import tree_sitter_rust as rust
from tree_sitter import Language, Parser

languages = {
    ".rs": rust.language(),
    ".sh": bash.language(),
    **{x: js.language() for x in (".js", ".mjs", ".cjs")},
}
parsers = {ext: Parser(Language(lang)) for ext, lang in languages.items()}
coverage = (
    json.loads(Path(sys.argv[1]).read_text())["files"] if len(sys.argv) > 1 else {}
)
writer = csv.writer(sys.stdout, delimiter="\t")
writer.writerow(["file", "line", "identifier", "kind", "covered_lines", "missed_lines"])
errors = []


def visit(node):
    if node.type in {
        "function_item",
        "function_definition",
        "function_declaration",
        "generator_function_declaration",
        "method_definition",
        "function_expression",
        "arrow_function",
        "generator_function",
    }:
        name = node.child_by_field_name("name")
        if name is None and node.parent.type in {
            "variable_declarator",
            "pair",
            "field_definition",
            "public_field_definition",
        }:
            name = (
                node.parent.child_by_field_name("name")
                or node.parent.child_by_field_name("key")
                or node.parent.child_by_field_name("property")
            )
        yield (
            node.start_point.row + 1,
            name.text.decode() if name else "(anonymous)",
            node.type,
        )
    for child in node.named_children:
        yield from visit(child)


files = (
    subprocess.check_output(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"]
    )
    .decode()
    .split("\0")
)
# Use the project's compiler to handle its own TSX grammar.
typescript = json.loads(
    subprocess.check_output(
        [
            "node",
            "-e",
            r"""
const ts=require('./web/node_modules/typescript'), fs=require('fs'), result={};
for(const path of JSON.parse(fs.readFileSync(0,'utf8'))){
 const src=ts.createSourceFile(path, fs.readFileSync(path,'utf8'),ts.ScriptTarget.Latest,true);
 if(src.parseDiagnostics.length) throw Error(path);
 const entries=result[path]=[];
 function walk(node) {
   if(ts.isFunctionLike(node) && node.body) {
     const name=node.name || node.parent.name;
     entries.push([src.getLineAndCharacterOfPosition(node.getStart(src)).line+1,
        name?.getText(src) || '(anonymous)',ts.SyntaxKind[node.kind]]);
   }
   ts.forEachChild(node,walk);
 }
 walk(src);
}
console.log(JSON.stringify(result))
""",
        ],
        input=json.dumps(
            [f for f in files if f.endswith((".ts", ".tsx")) and Path(f).is_file()]
        ).encode(),
    )
)
for file in sorted(set(files)):
    path = Path(file)
    if (
        not path.is_file()
        or "/vendor/" in file
        or "/dist/" in file
        or file.endswith((".bundle.js", "render/page-kit/kit.js", "render/kit.mjs"))
    ):
        continue
    if path.suffix == ".py":
        definitions = sorted(
            (n.lineno, n.name, type(n).__name__)
            for n in ast.walk(ast.parse(path.read_bytes()))
            if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
        )
    elif file in typescript:
        definitions = typescript[file]
    elif path.suffix in parsers:
        root = parsers[path.suffix].parse(path.read_bytes()).root_node
        if root.has_error:
            errors.append(file)
        definitions = visit(root)
    else:
        continue
    metrics = {
        v["start_line"]: v["summary"]
        for k, v in coverage.get(file, {}).get("functions", {}).items()
        if k
    }
    for lineno, name, kind in definitions:
        summary = metrics.get(lineno, {})
        writer.writerow(
            [
                file,
                lineno,
                name,
                kind,
                summary.get("covered_lines", ""),
                summary.get("missing_lines", ""),
            ]
        )
if errors:
    print("Parsing warnings", errors, file=sys.stderr)
