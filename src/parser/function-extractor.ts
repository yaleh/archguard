/**
 * FunctionExtractor - Extracts exported standalone function entities from TypeScript source files
 * Phase B-P3: Standalone Function Entity Extraction
 */

import {
  Node,
  type SourceFile,
  type FunctionDeclaration,
  type VariableDeclaration,
  type ArrowFunction,
  type FunctionExpression,
  type Identifier,
} from 'ts-morph';
import type { Entity, Member } from '@/types/index.js';
import { extractFunctionSignature } from '@/parser/function-signature-extractor.js';

/**
 * What a variable initializer may resolve to: an inline function, or (when a HOC
 * wraps a named function reference) the identifier naming that function.
 */
type FunctionInitializer = ArrowFunction | FunctionExpression | Identifier;

/**
 * A single function entity's backing AST nodes.
 *
 * `functionNode` is the node the entity's parameters are read from (an
 * `Identifier` for a HOC-wrapped named function reference, which has no inline
 * parameter list). `declarationNode` is the node used for source location —
 * either the function declaration itself or the const's variable declaration.
 */
export interface FunctionEntitySource {
  id: string;
  name: string;
  functionNode: FunctionDeclaration | ArrowFunction | FunctionExpression | Identifier;
  declarationNode: FunctionDeclaration | VariableDeclaration;
}

/**
 * Higher-order component wrappers whose first argument is the actual component
 * function. `export const X = memo(() => ...)` is a function declaration in
 * everything but syntax: the entity belongs to the wrapped function.
 */
const HOC_WRAPPER_NAMES = new Set(['memo', 'forwardRef']);

/**
 * Extracts exported standalone function entities from a TypeScript SourceFile.
 * Handles:
 *  - Named exported function declarations: export function foo(...)
 *  - Exported arrow-function consts: export const bar = (...) => ...
 *  - Exported function-expression consts: export const baz = function(...) { ... }
 *  - HOC-wrapped arrow/function-expression consts:
 *      export const Qux = memo((...) => ...)
 *      export const Quux = forwardRef<HTMLDivElement, P>(function Quux() { ... })
 *      export const Corge = React.memo(() => ...)
 *      export const MarkdownBody = memo(MarkdownBodyRenderer)  // named function reference
 *      (nested wrappers such as memo(forwardRef(...)) are unwrapped recursively)
 *  - Declarations that are exported by reference rather than by modifier:
 *      const Grault = memo(...); export default Grault;
 *      const Garply = (...) => ...; export default memo(Garply);
 *      function Waldo(...) {}; export default React.memo(Waldo);
 *      const Fred = memo(...); export { Fred };
 */
export class FunctionExtractor {
  /**
   * Extract all exported standalone function entities from a SourceFile.
   * @param sourceFile - ts-morph SourceFile
   * @param relativeFilePath - workspace-relative file path used for entity IDs and sourceLocation
   * @returns Array of Entity objects with type 'function'
   */
  extract(sourceFile: SourceFile, relativeFilePath: string): Entity[] {
    return this.collectEntitySources(sourceFile, relativeFilePath).map((source) => {
      const entity: Entity = {
        id: source.id,
        name: source.name,
        type: 'function',
        visibility: 'public',
        members: this.extractParamsAsMembers(source.functionNode),
        sourceLocation: {
          file: relativeFilePath,
          startLine: source.declarationNode.getStartLineNumber(),
          endLine: source.declarationNode.getEndLineNumber(),
        },
      };
      const signature = extractFunctionSignature(sourceFile, source.functionNode);
      if (signature) entity.signature = signature;
      return entity;
    });
  }

  /**
   * Enumerate the AST nodes that back this file's function entities.
   *
   * This is the single source of truth for "which declarations count as
   * exported function entities": `extract()` builds its entities from this
   * list, and `CallEdgeExtractor` scans exactly these bodies so the call graph
   * can never drift from the entity surface.
   */
  collectEntitySources(sourceFile: SourceFile, relativeFilePath: string): FunctionEntitySource[] {
    const sources: FunctionEntitySource[] = [];
    const referencedExports = this.collectReferencedExportNames(sourceFile);

    // 1. Named exported function declarations: export function foo(...)
    for (const fn of sourceFile.getFunctions()) {
      const name = fn.getName();
      if (!name) continue;
      if (!fn.isExported() && !referencedExports.has(name)) continue;
      sources.push({
        id: `${relativeFilePath}.${name}`,
        name,
        functionNode: fn,
        declarationNode: fn,
      });
    }

    // 2. Arrow / function-expression const exports:
    //    export const bar = (...) => ...
    //    export const baz = function(...) { ... }
    //    plus HOC-wrapped variants (memo / forwardRef / React.memo / React.forwardRef)
    //    and declarations referenced by `export default` / `export { ... }`.
    for (const stmt of sourceFile.getVariableStatements()) {
      const statementIsExported = stmt.isExported();
      for (const decl of stmt.getDeclarations()) {
        const name = decl.getName();
        if (!statementIsExported && !referencedExports.has(name)) continue;
        const init = decl.getInitializer();
        if (!init) continue;
        const fn = this.unwrapFunctionInitializer(init);
        if (!fn) continue;
        sources.push({
          id: `${relativeFilePath}.${name}`,
          name,
          functionNode: fn,
          declarationNode: decl,
        });
      }
    }

    return sources;
  }

  /**
   * Collect names of top-level declarations that are exported by reference:
   *  - `export default <Identifier>`
   *  - `export default memo/forwardRef/React.memo/React.forwardRef(<Identifier>)`
   *  - `export { A, B as C }` (local exports only; re-exports from another module
   *    reference declarations that live elsewhere and are ignored)
   */
  private collectReferencedExportNames(sourceFile: SourceFile): Set<string> {
    const names = new Set<string>();

    for (const assignment of sourceFile.getExportAssignments()) {
      if (assignment.isExportEquals()) continue;
      const expression = assignment.getExpression();
      for (const name of this.collectHocTargetIdentifiers(expression)) {
        names.add(name);
      }
    }

    for (const declaration of sourceFile.getExportDeclarations()) {
      if (declaration.getModuleSpecifier()) continue;
      for (const specifier of declaration.getNamedExports()) {
        names.add(specifier.getName());
      }
    }

    return names;
  }

  /**
   * Resolve an expression used in an export position to the identifiers whose
   * declarations it exports. Unwraps HOC wrapper calls the same way
   * `unwrapFunctionInitializer` does, so `export default memo(Foo)` exports `Foo`.
   */
  private collectHocTargetIdentifiers(expression: Node): string[] {
    let current: Node = expression;
    while (Node.isParenthesizedExpression(current)) {
      current = current.getExpression();
    }
    if (Node.isIdentifier(current)) {
      return [current.getText()];
    }

    const names: string[] = [];
    const seen = new Set<Node>();
    while (Node.isCallExpression(current) && !seen.has(current)) {
      seen.add(current);
      if (!this.isHocWrapperCall(current)) break;
      const [firstArg] = current.getArguments();
      if (!firstArg) break;
      current = firstArg;
      while (Node.isParenthesizedExpression(current)) {
        current = current.getExpression();
      }
      if (Node.isIdentifier(current)) {
        names.push(current.getText());
        break;
      }
    }

    return names;
  }

  /**
   * Resolve a variable initializer to the function it declares, looking through
   * HOC wrapper calls.
   *
   * Returns the initializer itself when it is an arrow / function expression, or
   * the first argument of `memo(...)` / `forwardRef(...)` (also `React.`-qualified),
   * unwrapping nested wrappers. The wrapped first argument may itself be a named
   * function reference (`memo(MarkdownBodyRenderer)`), in which case the identifier
   * is returned and the entity takes the const's name. Returns undefined for
   * anything else.
   */
  private unwrapFunctionInitializer(init: Node): FunctionInitializer | undefined {
    let current: Node = init;
    // Parentheses may survive as explicit nodes in some ts-morph versions.
    while (Node.isParenthesizedExpression(current)) {
      current = current.getExpression();
    }
    if (Node.isArrowFunction(current) || Node.isFunctionExpression(current)) {
      return current;
    }

    const seen = new Set<Node>();
    while (Node.isCallExpression(current) && !seen.has(current)) {
      seen.add(current);
      if (!this.isHocWrapperCall(current)) return undefined;
      const [firstArg] = current.getArguments();
      if (!firstArg) return undefined;
      current = firstArg;
      while (Node.isParenthesizedExpression(current)) {
        current = current.getExpression();
      }
      if (Node.isArrowFunction(current) || Node.isFunctionExpression(current)) {
        return current;
      }
      // `memo(NamedFunction)`: the wrapped component is a named function reference
      // rather than an inline function. There is no body to read parameters from,
      // but the const still declares a function entity — fall back to the identifier.
      if (Node.isIdentifier(current)) {
        return current;
      }
    }

    return undefined;
  }

  /**
   * True when the callee is `memo(...)`, `forwardRef(...)`, `React.memo(...)`
   * or `React.forwardRef(...)`.
   */
  private isHocWrapperCall(call: Node): boolean {
    if (!Node.isCallExpression(call)) return false;
    const callee = call.getExpression();
    if (Node.isIdentifier(callee)) {
      return HOC_WRAPPER_NAMES.has(callee.getText());
    }
    if (Node.isPropertyAccessExpression(callee)) {
      return (
        callee.getExpression().getText() === 'React' && HOC_WRAPPER_NAMES.has(callee.getName())
      );
    }
    return false;
  }

  /**
   * Extract parameters from a function/arrow/expression node as Member objects.
   * Parameters are represented as members with type 'field' so they satisfy the
   * Member interface (which requires a MemberType).
   */
  private extractParamsAsMembers(
    fn: FunctionDeclaration | ArrowFunction | FunctionExpression | Identifier
  ): Member[] {
    // A HOC-wrapped named function reference has no inline parameter list.
    if (Node.isIdentifier(fn)) return [];
    return fn.getParameters().map((p) => ({
      name: p.getName(),
      type: 'field' as const,
      visibility: 'public' as const,
      fieldType: p.getType().getText(),
    }));
  }
}
