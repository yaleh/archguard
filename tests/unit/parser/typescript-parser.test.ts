/**
 * Unit tests for TypeScriptParser - Story 6
 * Testing complete Arch-JSON generation
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { TypeScriptParser } from '@/parser/typescript-parser';

let sharedParser: TypeScriptParser;

beforeAll(() => {
  sharedParser = new TypeScriptParser();
});

describe('TypeScriptParser - Single File', () => {
  it('should parse a simple class file', () => {
    const code = `
      export class User {
        name: string;
        age: number;

        constructor(name: string, age: number) {
          this.name = name;
          this.age = age;
        }

        greet(): string {
          return \`Hello, \${this.name}\`;
        }
      }
    `;

    const result = sharedParser.parseCode(code);

    expect(result.version).toBe('1.2');
    expect(result.language).toBe('typescript');
    expect(result.timestamp).toBeDefined();
    expect(result.sourceFiles).toHaveLength(1);
    expect(result.entities).toHaveLength(1);
    expect(result.entities[0]?.name).toBe('User');
  });

  it('should parse file with multiple entities', () => {
    const code = `
      export interface IUser {
        name: string;
      }

      export class User implements IUser {
        name: string;
      }

      export enum Role {
        Admin,
        User
      }
    `;

    const result = sharedParser.parseCode(code);

    expect(result.entities).toHaveLength(3);

    const interface_ = result.entities.find((e) => e.type === 'interface');
    expect(interface_?.name).toBe('IUser');

    const class_ = result.entities.find((e) => e.type === 'class');
    expect(class_?.name).toBe('User');

    const enum_ = result.entities.find((e) => e.type === 'enum');
    expect(enum_?.name).toBe('Role');
  });

  it('should extract relations', () => {
    const code = `
      export class BaseService {}

      export interface ILogger {}

      export class UserService extends BaseService implements ILogger {
        private db: Database;

        findUser(id: string): User {
          return new User();
        }
      }

      export class Database {}
      export class User {}
    `;

    const result = sharedParser.parseCode(code);

    expect(result.relations.length).toBeGreaterThan(0);

    // After qualifyRelations post-pass: source is scoped to the file path
    // Default filePath for parseCode() is 'source.ts', so qualified ID is 'source.ts.UserService'
    const inheritance = result.relations.find(
      (r) => r.type === 'inheritance' && r.source === 'source.ts.UserService'
    );
    expect(inheritance).toBeDefined();

    const implementation = result.relations.find(
      (r) => r.type === 'implementation' && r.source === 'source.ts.UserService'
    );
    expect(implementation).toBeDefined();
  });
});

describe('TypeScriptParser - JSON Serialization', () => {
  it('should generate valid JSON', () => {
    const code = `
      export class User {
        name: string;
      }
    `;

    const result = sharedParser.parseCode(code);
    const json = JSON.stringify(result);

    // Verify JSON is valid
    expect(() => {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
      const _parsed = JSON.parse(json);
      // eslint-disable-next-line @typescript-eslint/no-unsafe-return
      return _parsed;
    }).not.toThrow();
  });

  it('should have correct structure', () => {
    const code = `
      export class User {
        name: string;
      }
    `;

    const result = sharedParser.parseCode(code);

    expect(result).toHaveProperty('version');
    expect(result).toHaveProperty('language');
    expect(result).toHaveProperty('timestamp');
    expect(result).toHaveProperty('sourceFiles');
    expect(result).toHaveProperty('entities');
    expect(result).toHaveProperty('relations');
  });
});

describe('TypeScriptParser - Complex Scenarios', () => {
  it('should handle decorators', () => {
    const code = `
      @Injectable()
      export class UserService {
        @Cache(60)
        findUser(id: string): User {
          return new User();
        }
      }

      export class User {}
    `;

    const result = sharedParser.parseCode(code);

    const userService = result.entities.find((e) => e.name === 'UserService');
    expect(userService?.decorators).toHaveLength(1);
    expect(userService?.decorators?.[0]?.name).toBe('Injectable');

    const method = userService?.members.find((m) => m.name === 'findUser');
    expect(method?.decorators).toHaveLength(1);
    expect(method?.decorators?.[0]?.name).toBe('Cache');
  });

  it('should handle generic types', () => {
    const code = `
      export class Container<T> {
        value: T;

        getValue(): T {
          return this.value;
        }
      }

      export interface Repository<T> {
        findById(id: string): T;
      }
    `;

    const result = sharedParser.parseCode(code);

    const container = result.entities.find((e) => e.name === 'Container');
    expect(container?.genericParams).toEqual(['T']);

    const repository = result.entities.find((e) => e.name === 'Repository');
    expect(repository?.genericParams).toEqual(['T']);
  });

  it('should handle abstract classes', () => {
    const code = `
      export abstract class BaseService {
        abstract process(): void;

        protected log(message: string): void {
          console.log(message);
        }
      }
    `;

    const result = sharedParser.parseCode(code);

    const baseService = result.entities.find((e) => e.name === 'BaseService');
    expect(baseService?.isAbstract).toBe(true);

    const processMethod = baseService?.members.find((m) => m.name === 'process');
    expect(processMethod?.isAbstract).toBe(true);
  });

  it('should handle const enums', () => {
    const code = `
      export const enum Direction {
        Up,
        Down,
        Left,
        Right
      }
    `;

    const result = sharedParser.parseCode(code);

    const direction = result.entities.find((e) => e.name === 'Direction');
    expect(direction?.isConst).toBe(true);
  });
});

describe('TypeScriptParser - Empty Cases', () => {
  it('should handle empty code', () => {
    const code = '';

    const result = sharedParser.parseCode(code);

    expect(result.entities).toHaveLength(0);
    expect(result.relations).toHaveLength(0);
  });

  it('should handle code with only imports', () => {
    const code = `
      import { Something } from 'somewhere';
    `;

    const result = sharedParser.parseCode(code);

    expect(result.entities).toHaveLength(0);
  });

  it('should handle code with only variables', () => {
    const code = `
      export const x = 1;
      export const y = 2;
    `;

    const result = sharedParser.parseCode(code);

    expect(result.entities).toHaveLength(0);
  });
});

describe('TypeScriptParser - File-scoped entity IDs with workspaceRoot (A-1 TDD)', () => {
  it('should produce file-scoped id when workspaceRoot is provided', () => {
    const parser = new TypeScriptParser('/project');
    const code = 'export class Config {}';

    const result = parser.parseCode(code, '/project/src/cli/config.ts');

    const entity = result.entities.find((e) => e.name === 'Config');
    expect(entity).toBeDefined();
    // id should be relative path + '.' + name
    expect(entity.id).toBe('src/cli/config.ts.Config');
  });

  it('should produce file-scoped id for interface when workspaceRoot is provided', () => {
    const parser = new TypeScriptParser('/project');
    const code = 'export interface IService {}';

    const result = parser.parseCode(code, '/project/src/core/service.ts');

    const entity = result.entities.find((e) => e.name === 'IService');
    expect(entity).toBeDefined();
    expect(entity.id).toBe('src/core/service.ts.IService');
  });

  it('should produce file-scoped id for enum when workspaceRoot is provided', () => {
    const parser = new TypeScriptParser('/project');
    const code = 'export enum Status { Active, Inactive }';

    const result = parser.parseCode(code, '/project/src/types/status.ts');

    const entity = result.entities.find((e) => e.name === 'Status');
    expect(entity).toBeDefined();
    expect(entity.id).toBe('src/types/status.ts.Status');
  });

  it('should use absolute path as id when no workspaceRoot provided', () => {
    // Without workspaceRoot, filePath is used as-is (absolute path or relative)
    const parser = new TypeScriptParser();
    const code = 'export class Config {}';

    const result = parser.parseCode(code, 'src/cli/config.ts');

    const entity = result.entities.find((e) => e.name === 'Config');
    expect(entity).toBeDefined();
    // With no workspaceRoot, path is passed as-is
    expect(entity.id).toBe('src/cli/config.ts.Config');
  });

  it('should produce distinct IDs for same class name in different files', () => {
    const parser = new TypeScriptParser('/project');
    const code = 'export class Config {}';

    const result1 = parser.parseCode(code, '/project/src/cli/config.ts');
    const result2 = parser.parseCode(code, '/project/src/server/config.ts');

    const id1 = result1.entities.find((e) => e.name === 'Config')?.id;
    const id2 = result2.entities.find((e) => e.name === 'Config')?.id;

    expect(id1).toBeDefined();
    expect(id2).toBeDefined();
    expect(id1).not.toBe(id2);
    expect(id1).toBe('src/cli/config.ts.Config');
    expect(id2).toBe('src/server/config.ts.Config');
  });
});

describe('TypeScriptParser - function signature parity (parseCode vs parseProject)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(tmpdir(), 'archguard-signature-'));
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('produces identical function signatures on both parsing paths', () => {
    const code = `
      type XService = { run(): void; name: string };
      export function create(deps: unknown): XService {
        return { run() {}, name: 'x' };
      }
    `;
    const filePath = path.join(tmpDir, 'src', 'factory.ts');
    mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    writeFileSync(filePath, code);

    const parser = new TypeScriptParser(tmpDir);
    const projectEntity = parser
      .parseProject(tmpDir, 'src/**/*.ts')
      .entities.find((entity) => entity.name === 'create');
    const codeEntity = parser
      .parseCode(code, filePath)
      .entities.find((entity) => entity.name === 'create');

    expect(projectEntity?.signature).toBeDefined();
    expect(codeEntity?.signature).toEqual(projectEntity?.signature);
  });
});

describe('TypeScriptParser - cross-file relation resolution (B-P1 TDD)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(tmpdir(), 'archguard-test-'));
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('resolves cross-file relation target to scoped ID', () => {
    // Create src/types/base.ts with a base class
    mkdirSync(path.join(tmpDir, 'src', 'types'), { recursive: true });
    writeFileSync(path.join(tmpDir, 'src', 'types', 'base.ts'), 'export class BaseGenerator {}');
    // Create src/mermaid/generator.ts that extends BaseGenerator via import.
    // Using 'extends' gives a bare-name target (not import-qualified) from RelationExtractor.
    mkdirSync(path.join(tmpDir, 'src', 'mermaid'), { recursive: true });
    writeFileSync(
      path.join(tmpDir, 'src', 'mermaid', 'generator.ts'),
      'import { BaseGenerator } from "../types/base.js";\nexport class Generator extends BaseGenerator {}'
    );

    const parser = new TypeScriptParser(tmpDir);
    const result = parser.parseProject(tmpDir, 'src/**/*.ts');

    // After P1 fix: relation target should be scoped to the file where BaseGenerator is defined
    const rel = result.relations.find((r) => r.target === 'src/types/base.ts.BaseGenerator');
    expect(rel).toBeDefined();
    // The bare 'BaseGenerator' should NOT remain as a target
    const bareRel = result.relations.find((r) => r.target === 'BaseGenerator');
    expect(bareRel).toBeUndefined();
  });

  it('filters out primitive type relations', () => {
    mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    writeFileSync(
      path.join(tmpDir, 'src', 'foo.ts'),
      'export class Foo { name: string = ""; count: number = 0; }'
    );

    const parser = new TypeScriptParser(tmpDir);
    const result = parser.parseProject(tmpDir, 'src/**/*.ts');

    const stringRel = result.relations.find((r) => r.target === 'string');
    expect(stringRel).toBeUndefined();
    const numberRel = result.relations.find((r) => r.target === 'number');
    expect(numberRel).toBeUndefined();
  });

  it('keeps unknown non-primitive relations for diagnostics', () => {
    mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    writeFileSync(
      path.join(tmpDir, 'src', 'foo.ts'),
      'export class Foo { handler!: SomeExternalType; }'
    );

    const parser = new TypeScriptParser(tmpDir);
    const result = parser.parseProject(tmpDir, 'src/**/*.ts');

    // SomeExternalType is unknown (not a primitive, not in project) — kept for diagnostics
    // Just assert no crash and entities exist
    expect(result.entities.length).toBeGreaterThan(0);
  });

  it('resolves relation source to scoped ID matching entity IDs', () => {
    mkdirSync(path.join(tmpDir, 'src', 'types'), { recursive: true });
    writeFileSync(path.join(tmpDir, 'src', 'types', 'index.ts'), 'export interface IService {}');
    mkdirSync(path.join(tmpDir, 'src', 'core'), { recursive: true });
    writeFileSync(
      path.join(tmpDir, 'src', 'core', 'service.ts'),
      'import { IService } from "../types/index.js";\nexport class ServiceImpl implements IService {}'
    );

    const parser = new TypeScriptParser(tmpDir);
    const result = parser.parseProject(tmpDir, 'src/**/*.ts');

    // Source should be scoped to the file where ServiceImpl is defined
    const implRel = result.relations.find(
      (r) => r.type === 'implementation' && r.target === 'src/types/index.ts.IService'
    );
    expect(implRel).toBeDefined();
    // Source should also be scoped
    expect(implRel.source).toBe('src/core/service.ts.ServiceImpl');
  });
});

describe('TypeScriptParser - path alias resolution (tsconfig.json)', () => {
  let tmpDir: string;

  afterEach(() => {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  it('resolves @/ path alias imports to scoped entity IDs when tsconfig.json is present', () => {
    tmpDir = mkdtempSync(path.join(tmpdir(), 'archguard-alias-'));

    // tsconfig.json with @/ paths alias (same structure as the real project)
    writeFileSync(
      path.join(tmpDir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          baseUrl: '.',
          paths: { '@/*': ['src/*'] },
        },
      })
    );

    mkdirSync(path.join(tmpDir, 'src', 'types'), { recursive: true });
    mkdirSync(path.join(tmpDir, 'src', 'app'), { recursive: true });

    // types/index.ts exports interface Foo
    writeFileSync(path.join(tmpDir, 'src', 'types', 'index.ts'), 'export interface Foo {}');

    // app/index.ts imports Foo via @/ alias and implements it (triggers relation extraction)
    writeFileSync(
      path.join(tmpDir, 'src', 'app', 'index.ts'),
      `import type { Foo } from '@/types/index';
export class App implements Foo {}`
    );

    const parser = new TypeScriptParser(tmpDir);
    const result = parser.parseProject(tmpDir, 'src/**/*.ts');

    // Entity for Foo must exist with scoped ID
    const fooEntity = result.entities.find((e) => e.name === 'Foo');
    expect(fooEntity).toBeDefined();
    expect(fooEntity?.id).toBe('src/types/index.ts.Foo');

    // Relation from App → Foo must have SCOPED target (not bare 'Foo')
    const rel = result.relations.find((r) => r.source.includes('App') && r.target.includes('Foo'));
    expect(rel).toBeDefined();
    expect(rel?.target).toBe('src/types/index.ts.Foo');
  });

  it('falls back gracefully when no tsconfig.json exists', () => {
    tmpDir = mkdtempSync(path.join(tmpdir(), 'archguard-notsconfig-'));
    mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    writeFileSync(path.join(tmpDir, 'src', 'foo.ts'), 'export class Foo {}');

    const parser = new TypeScriptParser(tmpDir);
    // Should not throw even without tsconfig
    const result = parser.parseProject(tmpDir, 'src/**/*.ts');
    expect(result.entities).toHaveLength(1);
    expect(result.entities[0]?.name).toBe('Foo');
  });
});

describe('TypeScriptParser - parseProject excludePatterns', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'archguard-parser-test-'));
    mkdirSync(path.join(tempDir, 'src'));
    mkdirSync(path.join(tempDir, 'generated'));
    writeFileSync(path.join(tempDir, 'src', 'service.ts'), 'export class Service {}');
    writeFileSync(path.join(tempDir, 'generated', 'gen.ts'), 'export class Generated {}');
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('should exclude files matching caller-supplied patterns in the fallback branch', () => {
    const parser = new TypeScriptParser(tempDir);
    // Pass undefined for externalProject to force the else-branch
    const result = parser.parseProject(tempDir, '**/*.ts', undefined, ['**/generated/**']);

    const generatedFiles = result.sourceFiles.filter((f) => f.includes('/generated/'));
    expect(generatedFiles).toHaveLength(0);
    const generatedEntities = result.entities.filter((e) => e.name === 'Generated');
    expect(generatedEntities).toHaveLength(0);
    // src/service.ts must still be present
    const serviceEntities = result.entities.filter((e) => e.name === 'Service');
    expect(serviceEntities).toHaveLength(1);
  });

  it('should still exclude test files by default even with no excludePatterns', () => {
    writeFileSync(path.join(tempDir, 'src', 'service.test.ts'), 'describe("x", () => {})');
    const parser = new TypeScriptParser(tempDir);
    const result = parser.parseProject(tempDir, '**/*.ts', undefined, []);

    const testFiles = result.sourceFiles.filter((f) => f.endsWith('.test.ts'));
    expect(testFiles).toHaveLength(0);
  });
});

describe('TypeScriptParser — qualifyRelations post-pass (Phase B fix)', () => {
  it('rewrites bare class name source to qualified entity ID in parseCode()', () => {
    const parser = new TypeScriptParser('/project');
    const code = `
      export class Bar {}
      export class Foo extends Bar {}
    `;
    const archJson = parser.parseCode(code, '/project/src/foo.ts');

    // Both Bar and Foo are in the same file so both should resolve to qualified IDs
    const rel = archJson.relations.find((r) => r.type === 'inheritance');
    expect(rel).toBeDefined();
    expect(rel?.source).toBe('src/foo.ts.Foo');
    expect(rel?.target).toBe('src/foo.ts.Bar');
  });

  it('resolves internal relations between two classes in the same file', () => {
    const parser = new TypeScriptParser('/project');
    const code = `
      export class Bar {}
      export class Foo extends Bar {}
    `;
    const archJson = parser.parseCode(code, '/project/src/both.ts');
    const barId = 'src/both.ts.Bar';
    const fooId = 'src/both.ts.Foo';

    const rel = archJson.relations.find((r) => r.type === 'inheritance');
    expect(rel?.source).toBe(fooId);
    expect(rel?.target).toBe(barId);
  });

  it('does not throw when relations is empty', () => {
    const parser = new TypeScriptParser('/project');
    const code = 'export class Alone {}';
    expect(() => parser.parseCode(code, '/project/src/alone.ts')).not.toThrow();
    const archJson = parser.parseCode(code, '/project/src/alone.ts');
    expect(archJson.relations).toHaveLength(0);
  });

  it('leaves unresolvable targets unchanged (external types stay as bare name)', () => {
    const parser = new TypeScriptParser('/project');
    const code = `
      import type { ExternalType } from 'some-lib';
      export class MyClass implements ExternalType {}
    `;
    const archJson = parser.parseCode(code, '/project/src/my-class.ts');
    const rel = archJson.relations.find((r) => r.type === 'implementation');
    // ExternalType has no entity in this file → target stays as 'ExternalType'
    expect(rel?.target).toBe('ExternalType');
    // Source is qualified to the file
    expect(rel?.source).toBe('src/my-class.ts.MyClass');
  });

  it('uses default filePath source.ts when no filePath provided', () => {
    const parser = new TypeScriptParser();
    const code = `
      export class Base {}
      export class Child extends Base {}
    `;
    const archJson = parser.parseCode(code); // default filePath = 'source.ts'
    const rel = archJson.relations.find((r) => r.type === 'inheritance');
    expect(rel?.source).toBe('source.ts.Child');
    expect(rel?.target).toBe('source.ts.Base');
  });
});

describe('TypeScriptParser - method-level call edge dedup (gap-call-edge-dedup-collapses-method-edges)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(tmpdir(), 'archguard-call-dedup-'));
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('keeps one call edge per calling method when two methods call the same target method', () => {
    mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    writeFileSync(path.join(tmpDir, 'src', 'b.ts'), 'export class B { x(): void {} }');
    writeFileSync(
      path.join(tmpDir, 'src', 'a.ts'),
      [
        "import { B } from './b.js';",
        'export class A {',
        '  private b: B;',
        '  constructor(b: B) { this.b = b; }',
        '  m1(): void { this.b.x(); }',
        '  m2(): void { this.b.x(); }',
        '}',
      ].join('\n')
    );

    const parser = new TypeScriptParser(tmpDir);
    const result = parser.parseProject(tmpDir, 'src/**/*.ts');

    const callEdges = result.relations.filter(
      (r) => r.type === 'call' && r.target === 'src/b.ts.B' && r.targetMethod === 'x'
    );
    // Before the fix the class-level dedup key collapsed these into one edge.
    expect(callEdges).toHaveLength(2);
    expect(callEdges.map((r) => r.sourceMethod).sort()).toEqual(['m1', 'm2']);
  });
});
