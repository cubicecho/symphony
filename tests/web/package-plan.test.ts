import { RequestError } from '../../web/src/core/gql.ts';
import {
  archiveBlobOf,
  archiveFileName,
  bindingInputsOf,
  canInstall,
  groupChanges,
  isSameRequest,
  type PlanRequest,
  planRequestOf,
  refusalOf,
  shortCommit,
} from '../../web/src/packages/package-plan.ts';

const PAGE = { kind: 'PAGE', key: 'home', action: 'CREATE' } as const;
const MODULE_A = { kind: 'MODULE', key: 'a', action: 'UPDATE' } as const;
const MODULE_B = { kind: 'MODULE', key: 'b', action: 'UNCHANGED' } as const;
const GRAPH = { kind: 'GRAPH', key: 'shop', action: 'DELETE' } as const;

const REQUEST: PlanRequest = {
  source: 'github:acme/kit@main',
  ref: null,
  bindings: [{ slot: 'orders', upstream: 'u1' }],
};

describe('groupChanges', () => {
  it('groups graphs, concepts, modules and pages in that order, skipping empty kinds and keeping the plan order', () => {
    expect(groupChanges([PAGE, MODULE_A, GRAPH, MODULE_B])).toEqual([
      { kind: 'GRAPH', label: 'Graphs', changes: [GRAPH] },
      { kind: 'MODULE', label: 'Modules', changes: [MODULE_A, MODULE_B] },
      { kind: 'PAGE', label: 'Pages', changes: [PAGE] },
    ]);
  });

  it('has no groups for a plan with no changes', () => {
    expect(groupChanges([])).toEqual([]);
  });
});

describe('bindingInputsOf', () => {
  it('lists each chosen slot once, sorted by slot', () => {
    expect(bindingInputsOf({ weather: 'u2', orders: 'u1' })).toEqual([
      { slot: 'orders', upstream: 'u1' },
      { slot: 'weather', upstream: 'u2' },
    ]);
  });
});

describe('planRequestOf', () => {
  it('trims the fields and reads a blank ref as none', () => {
    expect(planRequestOf({ source: '  github:acme/kit@main ', ref: '  ' }, { orders: 'u1' })).toEqual(REQUEST);
  });

  it('keeps a ref that was typed', () => {
    expect(planRequestOf({ source: 'kit', ref: ' v2 ' }, {}).ref).toBe('v2');
  });
});

describe('isSameRequest', () => {
  it('matches an equal request', () => {
    expect(isSameRequest(REQUEST, { ...REQUEST, bindings: [{ slot: 'orders', upstream: 'u1' }] })).toBe(true);
  });

  it('tells a different ref or binding apart', () => {
    expect(isSameRequest(REQUEST, { ...REQUEST, ref: 'v2' })).toBe(false);
    expect(isSameRequest(REQUEST, { ...REQUEST, bindings: [{ slot: 'orders', upstream: 'u2' }] })).toBe(false);
    expect(isSameRequest(REQUEST, { ...REQUEST, bindings: [] })).toBe(false);
  });
});

describe('canInstall', () => {
  const ready = { plan: { canApply: true }, planned: REQUEST, wanted: REQUEST, isPlanning: false };

  it('allows an applicable plan of what is on screen', () => {
    expect(canInstall(ready)).toBe(true);
  });

  it('refuses before a preview, while planning, for a blocked plan, and once the fields moved on', () => {
    expect(canInstall({ ...ready, plan: undefined, planned: undefined })).toBe(false);
    expect(canInstall({ ...ready, isPlanning: true })).toBe(false);
    expect(canInstall({ ...ready, plan: { canApply: false } })).toBe(false);
    expect(canInstall({ ...ready, wanted: { ...REQUEST, source: 'github:acme/other@main' } })).toBe(false);
  });
});

describe('shortCommit', () => {
  it("shortens a hash to git's seven characters, and leaves a local directory's none alone", () => {
    expect(shortCommit('0123456789abcdef')).toBe('0123456');
    expect(shortCommit(null)).toBeNull();
  });
});

describe('archive download', () => {
  it('names the file after the package', () => {
    expect(archiveFileName('orders-kit')).toBe('orders-kit.tar.gz');
  });

  it('decodes the base64 archive to its bytes', async () => {
    const bytes = [0x1f, 0x8b, 0x08, 0x00, 0xff];
    const blob = archiveBlobOf(Buffer.from(bytes).toString('base64'));
    expect(blob.type).toBe('application/gzip');
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual(bytes);
  });
});

describe('refusalOf', () => {
  it('lists the problems a refused install carries', () => {
    const error = new RequestError([
      { message: "The package can't be installed.", extensions: { code: 'BAD_USER_INPUT', problems: ['a', 'b'] } },
    ]);
    expect(refusalOf(error)).toEqual(['a', 'b']);
  });

  it("falls back to the error's message", () => {
    expect(refusalOf(new RequestError([{ message: 'Not found' }]))).toEqual(['Not found']);
    expect(refusalOf(new Error('Failed to fetch'))).toEqual(['Failed to fetch']);
  });
});
