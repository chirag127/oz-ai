import { describe, expect, expectTypeOf, it } from 'vitest';
import type * as vscode from 'vscode';
import type { SecretStorageLike, WorkspaceLike } from '../src/vscode/index.js';

describe('vscode types (optional peer @types/vscode)', () => {
  it('context.secrets and vscode.workspace fit the oz-ai store options', () => {
    expectTypeOf<vscode.SecretStorage>().toExtend<SecretStorageLike>();
    expectTypeOf<typeof vscode.workspace>().toExtend<WorkspaceLike>();
    expect(true).toBe(true);
  });
});
