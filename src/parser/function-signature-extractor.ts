/**
 * FunctionSignatureExtractor — syntactic return-shape facts for standalone functions.
 *
 * The parser intentionally avoids the TypeChecker here: `parseCode` has no
 * project/checker while `parseProject` does, and the signature must be
 * identical on both paths and reproducible. Every fact below is read off the
 * AST (annotations, return expressions, same-file type aliases/interfaces).
 *
 * Nothing is guessed: a return type that cannot be resolved syntactically only
 * contributes its annotation text; a HOC wrapping a named function reference
 * contributes no signature at all.
 */

import {
  Node,
  SyntaxKind,
  type ArrowFunction,
  type CallExpression,
  type FunctionDeclaration,
  type FunctionExpression,
  type Identifier,
  type MethodDeclaration,
  type ObjectLiteralExpression,
  type ParameterDeclaration,
  type SourceFile,
  type TypeLiteralNode,
  type TypeNode,
} from 'ts-morph';
import type { FunctionSignature, ReturnedMember, ReturnedMemberParameter } from '@/types/index.js';

type FunctionLikeNode = FunctionDeclaration | ArrowFunction | FunctionExpression;

interface MethodLikeNode {
  getReturnTypeNode(): TypeNode | undefined;
  getParameters(): ParameterDeclaration[];
}

type ObjectMemberNode = TypeLiteralNode | import('ts-morph').InterfaceDeclaration;

interface ResolvedAnnotation {
  /** Annotation source text, for non-inline names. */
  returnType?: string;
  members?: ReturnedMember[];
  complete?: boolean;
  returnsObjectLiteral: boolean;
}

interface BodyAnalysis {
  returnsObjectLiteral: boolean;
  members?: ReturnedMember[];
  complete: boolean;
}

/**
 * Extract the syntactic signature of a standalone function entity.
 *
 * Returns undefined when there is nothing readable to report: a HOC-wrapped
 * named function reference, or a plain function with no return annotation, not
 * async, and no object-literal return. Keeping the field absent avoids adding
 * noise to every function entity in an ArchJSON.
 */
export function extractFunctionSignature(
  sourceFile: SourceFile,
  fn: FunctionDeclaration | ArrowFunction | FunctionExpression | Identifier
): FunctionSignature | undefined {
  // `memo(NamedFn)`: the entity is the const, but its shape lives in a named
  // function elsewhere. Guessing that shape is out of scope.
  if (Node.isIdentifier(fn)) return undefined;

  const returnTypeNode = fn.getReturnTypeNode();
  const isAsync = fn.isAsync();

  let returnType: string | undefined;
  let returnedMembers: ReturnedMember[] | undefined;
  let returnedMembersComplete: boolean | undefined;
  let returnsObjectLiteral = false;

  if (returnTypeNode) {
    const resolved = resolveNamedAnnotation(sourceFile, returnTypeNode);
    if (resolved) {
      returnType = resolved.returnType;
      returnedMembers = resolved.members;
      returnedMembersComplete = resolved.complete;
      returnsObjectLiteral = resolved.returnsObjectLiteral;
    } else {
      // Union / promise / function type / generic instantiation: keep the
      // annotation text, but no member list can be derived from it.
      returnType = normalizeWhitespace(returnTypeNode.getText());
    }
  }

  const body = analyzeBody(fn);
  returnsObjectLiteral = returnsObjectLiteral || body.returnsObjectLiteral;

  if (returnedMembers === undefined && body.members !== undefined) {
    returnedMembers = body.members;
    returnedMembersComplete = body.complete;
  } else if (returnedMembers !== undefined) {
    returnedMembersComplete = (returnedMembersComplete ?? true) && body.complete;
  }

  // No readable fact at all: omit the key entirely.
  if (!returnTypeNode && !isAsync && !returnsObjectLiteral) return undefined;

  const signature: FunctionSignature = {};
  if (returnType !== undefined) signature.returnType = returnType;
  if (isAsync) signature.isAsync = true;
  if (returnsObjectLiteral) signature.returnsObjectLiteral = true;
  if (returnedMembers !== undefined) {
    signature.returnedMembers = returnedMembers;
    signature.returnedMembersComplete = returnedMembersComplete ?? false;
  }
  return signature;
}

/**
 * Resolve a return annotation to same-file member facts.
 *
 * Returns undefined for annotations that are not names or inline literals
 * (unions, generic instantiations, function types, …). A pure inline
 * `{ ... }` resolves with no `returnType` (the members carry it).
 */
function resolveNamedAnnotation(
  sourceFile: SourceFile,
  annotation: TypeNode
): ResolvedAnnotation | undefined {
  const node = unwrapParenthesizedType(annotation);

  if (Node.isTypeLiteral(node)) {
    const collected = collectTypeMembers(node);
    return {
      members: collected.members,
      complete: collected.complete,
      returnsObjectLiteral: true,
    };
  }

  if (!Node.isTypeReference(node) || node.getTypeArguments().length > 0) return undefined;

  const typeName = node.getTypeName();
  if (!Node.isIdentifier(typeName)) return undefined;
  const name = typeName.getText();
  const annotationText = normalizeWhitespace(annotation.getText());

  // A class return type contributes only its name — its members are the class
  // entity's, not the returned object literal's.
  if (sourceFile.getClass(name)) {
    return { returnType: annotationText, returnsObjectLiteral: false };
  }

  const typeAlias = sourceFile.getTypeAlias(name);
  if (typeAlias) {
    const aliasTypeNode = typeAlias.getTypeNode();
    if (aliasTypeNode && Node.isTypeLiteral(unwrapParenthesizedType(aliasTypeNode))) {
      const collected = collectTypeMembers(
        unwrapParenthesizedType(aliasTypeNode) as TypeLiteralNode
      );
      return {
        returnType: annotationText,
        members: collected.members,
        complete: collected.complete,
        // A TypeLiteral alias describes an object literal shape.
        returnsObjectLiteral: true,
      };
    }
    return { returnType: annotationText, returnsObjectLiteral: false };
  }

  const iface = sourceFile.getInterface(name);
  if (iface) {
    const collected = collectTypeMembers(iface);
    return {
      returnType: annotationText,
      members: collected.members,
      // `extends` can add members the direct list does not show.
      complete: collected.complete && iface.getExtends().length === 0,
      // An interface says nothing about the expression form; the body decides.
      returnsObjectLiteral: false,
    };
  }

  // Unknown / imported type: keep the name, claim nothing about members.
  return { returnType: annotationText, returnsObjectLiteral: false };
}

function unwrapParenthesizedType(node: TypeNode): TypeNode {
  let current = node;
  while (Node.isParenthesizedTypeNode(current)) {
    current = current.getTypeNode();
  }
  return current;
}

/**
 * Read members of a same-file type literal or interface (direct members only).
 *
 * `complete` is false when a construct could hide members: computed property
 * names, call/construct/index signatures. Interface `extends` is handled by the
 * caller.
 */
function collectTypeMembers(node: ObjectMemberNode): {
  members: ReturnedMember[];
  complete: boolean;
} {
  const members: ReturnedMember[] = [];
  let complete = true;

  for (const member of node.getMembers()) {
    if (Node.isPropertySignature(member)) {
      const nameNode = member.getNameNode();
      if (Node.isComputedPropertyName(nameNode)) {
        complete = false;
        continue;
      }
      const field: ReturnedMember = { name: member.getName(), kind: 'field' };
      const typeNode = member.getTypeNode();
      if (typeNode) field.type = normalizeWhitespace(typeNode.getText());
      members.push(field);
      continue;
    }

    if (Node.isMethodSignature(member)) {
      if (Node.isComputedPropertyName(member.getNameNode())) {
        complete = false;
        continue;
      }
      members.push(buildMethodMember(member.getName(), member));
      continue;
    }

    if (Node.isGetAccessorDeclaration(member) || Node.isSetAccessorDeclaration(member)) {
      members.push(buildMethodMember(member.getName(), member));
      continue;
    }

    // Call / construct / index signatures cannot be named.
    complete = false;
  }

  return { members, complete };
}

/**
 * Read members of an object literal expression, in declaration order.
 */
function collectObjectLiteralMembers(literal: ObjectLiteralExpression): {
  members: ReturnedMember[];
  complete: boolean;
} {
  const members: ReturnedMember[] = [];
  let complete = true;

  for (const property of literal.getProperties()) {
    if (Node.isSpreadAssignment(property)) {
      complete = false;
      continue;
    }

    if (Node.isPropertyAssignment(property)) {
      if (Node.isComputedPropertyName(property.getNameNode())) {
        complete = false;
        continue;
      }
      const name = property.getName();
      const initializer = property.getInitializer();
      if (
        initializer &&
        (Node.isArrowFunction(initializer) || Node.isFunctionExpression(initializer))
      ) {
        members.push(buildMethodMember(name, initializer));
      } else {
        members.push({ name, kind: 'field' });
      }
      continue;
    }

    if (Node.isShorthandPropertyAssignment(property)) {
      members.push({ name: property.getName(), kind: 'field' });
      continue;
    }

    if (Node.isMethodDeclaration(property)) {
      members.push(buildMethodMember(property.getName(), property));
      continue;
    }

    if (Node.isGetAccessorDeclaration(property) || Node.isSetAccessorDeclaration(property)) {
      members.push(buildMethodMember(property.getName(), property));
      continue;
    }

    // Anything else (e.g. a computed accessor) is not statically nameable.
    complete = false;
  }

  return { members, complete };
}

function buildMethodMember(name: string, node: MethodLikeNode | MethodDeclaration): ReturnedMember {
  const member: ReturnedMember = { name, kind: 'method' };
  const returnTypeNode = node.getReturnTypeNode();
  if (returnTypeNode) member.type = normalizeWhitespace(returnTypeNode.getText());

  const parameters = node.getParameters().map(toReturnedParameter);
  if (parameters.length > 0) member.parameters = parameters;
  return member;
}

function toReturnedParameter(parameter: ParameterDeclaration): ReturnedMemberParameter {
  const result: ReturnedMemberParameter = { name: parameter.getName() };
  const typeNode = parameter.getTypeNode();
  if (typeNode) result.type = normalizeWhitespace(typeNode.getText());
  return result;
}

/**
 * Inspect the function body's return expressions.
 *
 * Nested functions are excluded: a return inside an inner arrow belongs to the
 * inner function, not to this entity.
 */
function analyzeBody(fn: FunctionLikeNode): BodyAnalysis {
  const body = fn.getBody();
  if (!body) return { returnsObjectLiteral: false, complete: true };

  const returnExpressions: Node[] = [];
  let sawMultipleReturns = false;

  if (body.getKind() === SyntaxKind.Block) {
    const returns = body
      .asKindOrThrow(SyntaxKind.Block)
      .getDescendantsOfKind(SyntaxKind.ReturnStatement)
      .filter(
        (statement) =>
          statement.getFirstAncestor((ancestor) => Node.isFunctionLikeDeclaration(ancestor)) === fn
      );
    if (returns.length > 1) sawMultipleReturns = true;
    for (const statement of returns) {
      const expression = statement.getExpression();
      if (expression) returnExpressions.push(expression);
    }
  } else {
    // Arrow concise body: the expression IS the returned value.
    returnExpressions.push(body);
  }

  let returnsObjectLiteral = false;
  let members: ReturnedMember[] | undefined;
  let complete = !sawMultipleReturns;

  for (const expression of returnExpressions) {
    const literal = unwrapToObjectLiteral(expression);
    if (!literal) continue;
    returnsObjectLiteral = true;
    const collected = collectObjectLiteralMembers(literal);
    if (members === undefined) {
      members = collected.members;
    } else {
      for (const member of collected.members) {
        if (!members.some((existing) => existing.name === member.name)) {
          members.push(member);
        }
      }
    }
    if (!collected.complete) complete = false;
  }

  return { returnsObjectLiteral, members, complete };
}

/**
 * Peel parentheses, `as` / `satisfies` / `<T>` / `!` wrappers and
 * `Object.freeze(...)` until an object literal (or something else) is reached.
 */
function unwrapToObjectLiteral(node: Node): ObjectLiteralExpression | undefined {
  let current = node;
  for (;;) {
    if (Node.isParenthesizedExpression(current)) {
      current = current.getExpression();
      continue;
    }
    if (
      Node.isAsExpression(current) ||
      Node.isSatisfiesExpression(current) ||
      Node.isTypeAssertion(current) ||
      Node.isNonNullExpression(current)
    ) {
      current = current.getExpression();
      continue;
    }
    if (Node.isCallExpression(current) && isObjectFreezeCall(current)) {
      const [firstArgument] = current.getArguments();
      if (!firstArgument) return undefined;
      current = firstArgument;
      continue;
    }
    break;
  }
  return Node.isObjectLiteralExpression(current) ? current : undefined;
}

function isObjectFreezeCall(call: CallExpression): boolean {
  const callee = call.getExpression();
  if (Node.isIdentifier(callee)) return callee.getText() === 'freeze';
  if (Node.isPropertyAccessExpression(callee)) {
    return callee.getExpression().getText() === 'Object' && callee.getName() === 'freeze';
  }
  return false;
}

/**
 * Collapse annotation whitespace so multi-line types compare and serialize
 * deterministically: `IFace |\n  null` → `IFace | null`.
 */
function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
