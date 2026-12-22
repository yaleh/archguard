import { describe, it, expect, beforeAll } from 'vitest';
import { Project } from 'ts-morph';
import { FunctionExtractor } from '../../../src/parser/function-extractor.js';
import { TypeScriptParser } from '../../../src/parser/typescript-parser.js';

/**
 * Syntactic return-shape facts for standalone function entities.
 *
 * These tests deliberately use the checker-less in-memory project: the
 * signature must be readable from the AST alone, so `parseCode` and
 * `parseProject` can never disagree.
 */
describe('function-signature-extractor', () => {
  let project: Project;

  beforeAll(() => {
    project = new Project({ useInMemoryFileSystem: true, compilerOptions: { target: 99 } });
  });

  const FILE = 'src/signature.ts';

  function entitiesOf(code: string) {
    const sourceFile = project.createSourceFile(FILE, code, { overwrite: true });
    return new FunctionExtractor().extract(sourceFile, FILE);
  }

  function entityOf(code: string, name: string) {
    const entity = entitiesOf(code).find((candidate) => candidate.name === name);
    if (!entity) throw new Error(`entity ${name} not extracted`);
    return entity;
  }

  function signatureOf(code: string, name: string) {
    return entityOf(code, name).signature;
  }

  it('reads a same-file interface return type and its members', () => {
    const signature = signatureOf(
      `
      export interface Service {
        name: string;
        run(): void;
      }
      export function createService(): Service {
        return { name: '', run() {} };
      }
      `,
      'createService'
    );

    expect(signature).toBeDefined();
    expect(signature?.returnType).toBe('Service');
    expect(signature?.returnsObjectLiteral).toBe(true);
    expect(signature?.returnedMembersComplete).toBe(true);
    expect(signature?.returnedMembers).toEqual([
      { name: 'name', kind: 'field', type: 'string' },
      { name: 'run', kind: 'method', type: 'void' },
    ]);
  });

  it('reads a same-file type alias whose type is a TypeLiteral', () => {
    const signature = signatureOf(
      `
      type XService = { start(): void; enabled: boolean };
      export function create(): XService {
        return { start() {}, enabled: true };
      }
      `,
      'create'
    );

    expect(signature?.returnType).toBe('XService');
    expect(signature?.returnsObjectLiteral).toBe(true);
    expect(signature?.returnedMembers).toEqual([
      { name: 'start', kind: 'method', type: 'void' },
      { name: 'enabled', kind: 'field', type: 'boolean' },
    ]);
    expect(signature?.returnedMembersComplete).toBe(true);
  });

  it('reads an inline TypeLiteral annotation without filling returnType', () => {
    const signature = signatureOf(
      `
      export function create(): { run(): void } {
        return { run() {} };
      }
      `,
      'create'
    );

    expect(signature?.returnType).toBeUndefined();
    expect(signature?.returnsObjectLiteral).toBe(true);
    expect(signature?.returnedMembers).toEqual([{ name: 'run', kind: 'method', type: 'void' }]);
  });

  it('reads an arrow concise body returning an object literal', () => {
    const signature = signatureOf(
      `
      export const create = (deps: unknown) => ({
        name: 'x',
        run(): number { return 1; },
      });
      `,
      'create'
    );

    expect(signature?.returnsObjectLiteral).toBe(true);
    expect(signature?.returnedMembers).toEqual([
      { name: 'name', kind: 'field' },
      { name: 'run', kind: 'method', type: 'number' },
    ]);
    expect(signature?.returnedMembersComplete).toBe(true);
  });

  it('reads parameters of returned methods from annotations only', () => {
    const signature = signatureOf(
      `
      export function create(): { add(a: number, b): number } {
        return { add(a: number, b) { return a; } };
      }
      `,
      'create'
    );

    expect(signature?.returnedMembers).toEqual([
      {
        name: 'add',
        kind: 'method',
        type: 'number',
        parameters: [{ name: 'a', type: 'number' }, { name: 'b' }],
      },
    ]);
  });

  it('peels parentheses, as const, satisfies and Object.freeze', () => {
    expect(signatureOf(`export const a = () => (({ one: 1 }));`, 'a')?.returnedMembers).toEqual([
      { name: 'one', kind: 'field' },
    ]);

    expect(
      signatureOf(`export const b = () => ({ two: 2 } as const);`, 'b')?.returnedMembers
    ).toEqual([{ name: 'two', kind: 'field' }]);

    expect(
      signatureOf(`export const c = () => ({ three: 3 } satisfies { three: number });`, 'c')
        ?.returnedMembers
    ).toEqual([{ name: 'three', kind: 'field' }]);

    expect(
      signatureOf(`export const d = () => Object.freeze({ four(): void {} });`, 'd')
        ?.returnedMembers
    ).toEqual([{ name: 'four', kind: 'method', type: 'void' }]);
  });

  it('keeps a Promise return annotation and marks async', () => {
    const signature = signatureOf(
      `
      export async function boot(): Promise<Service> {
        return {} as Service;
      }
      `,
      'boot'
    );

    expect(signature?.isAsync).toBe(true);
    expect(signature?.returnType).toBe('Promise<Service>');
  });

  it('normalizes multi-line union annotations to single spaces', () => {
    const signature = signatureOf(
      `
      export interface IFace { run(): void }
      export function maybe(): IFace |
        null {
        return null;
      }
      `,
      'maybe'
    );

    expect(signature?.returnType).toBe('IFace | null');
    expect(signature).not.toHaveProperty('returnsObjectLiteral');
  });

  it('omits the signature for a plain function with no readable fact', () => {
    const entity = entityOf(
      `
      export function internalHelper() {
        doWork();
      }
      export function doWork() {}
      `,
      'internalHelper'
    );

    expect(entity).toBeDefined();
    expect(entity).not.toHaveProperty('signature');
  });

  it('omits the signature for a HOC-wrapped named function reference', () => {
    const entity = entityOf(
      `
      declare function memo<T>(component: T): T;
      function MarkdownBodyRenderer(): void {}
      export const MarkdownBody = memo(MarkdownBodyRenderer);
      `,
      'MarkdownBody'
    );

    expect(entity).toBeDefined();
    expect(entity).not.toHaveProperty('signature');
  });

  it('marks spread members incomplete while listing the statically known ones', () => {
    const signature = signatureOf(
      `
      type XService = { known: string };
      export function create(base: object): XService {
        return { ...base, known: 'x' };
      }
      `,
      'create'
    );

    expect(signature?.returnedMembers).toEqual([{ name: 'known', kind: 'field', type: 'string' }]);
    expect(signature?.returnedMembersComplete).toBe(false);
  });

  it('marks computed keys incomplete', () => {
    const signature = signatureOf(
      `
      type XService = { known: string };
      export function create(key: string): XService {
        return { known: 'x', [key]: 1 };
      }
      `,
      'create'
    );

    expect(signature?.returnedMembers).toEqual([{ name: 'known', kind: 'field', type: 'string' }]);
    expect(signature?.returnedMembersComplete).toBe(false);
  });

  it('marks multiple returns incomplete and keeps static members', () => {
    const signature = signatureOf(
      `
      type XService = { known: string };
      export function create(flag: boolean): XService {
        if (flag) {
          return { known: 'a' };
        }
        return { known: 'b' };
      }
      `,
      'create'
    );

    expect(signature?.returnsObjectLiteral).toBe(true);
    expect(signature?.returnedMembers).toEqual([{ name: 'known', kind: 'field', type: 'string' }]);
    expect(signature?.returnedMembersComplete).toBe(false);
  });

  it('lists only direct interface members when the interface extends another', () => {
    const signature = signatureOf(
      `
      interface Base { id: string }
      interface Service extends Base { run(): void }
      export function create(): Service {
        return { id: '', run() {} };
      }
      `,
      'create'
    );

    expect(signature?.returnedMembers).toEqual([{ name: 'run', kind: 'method', type: 'void' }]);
    expect(signature?.returnedMembersComplete).toBe(false);
  });

  it('does not attribute a nested function return literal to the outer function', () => {
    const signature = signatureOf(
      `
      export function outer() {
        const inner = () => ({ hidden: 1 });
        void inner;
        return { visible: 1 };
      }
      `,
      'outer'
    );

    expect(signature?.returnedMembers).toEqual([{ name: 'visible', kind: 'field' }]);
    expect(signature?.returnedMembersComplete).toBe(true);
  });

  it('fills returnType for a class return without copying its members', () => {
    const signature = signatureOf(
      `
      export class Service { run(): void {} }
      export function create(): Service {
        return new Service();
      }
      `,
      'create'
    );

    expect(signature?.returnType).toBe('Service');
    expect(signature?.returnedMembers).toBeUndefined();
  });

  it('is deterministic across two parses of the same source', () => {
    const code = `
      type XService = { b: string; a(): number };
      export function create(): XService {
        return { b: 'x', a() { return 1; } };
      }
    `;

    const first = signatureOf(code, 'create');
    const second = signatureOf(code, 'create');
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    // Declaration order is preserved, not sorted.
    expect(first?.returnedMembers?.map((member) => member.name)).toEqual(['b', 'a']);
  });

  it('never adds the signature to non-function entities', () => {
    const result = new TypeScriptParser().parseCode(
      `
      export class NotAFunction { run(): void {} }
      export interface Shape { run(): void }
      export function create(): { run(): void } { return { run() {} }; }
      `
    );

    const classEntity = result.entities.find((entity) => entity.name === 'NotAFunction');
    const interfaceEntity = result.entities.find((entity) => entity.name === 'Shape');
    const functionEntity = result.entities.find((entity) => entity.name === 'create');

    expect(classEntity).toBeDefined();
    expect(classEntity).not.toHaveProperty('signature');
    expect(interfaceEntity).toBeDefined();
    expect(interfaceEntity).not.toHaveProperty('signature');
    expect(functionEntity).toHaveProperty('signature');
  });
});
