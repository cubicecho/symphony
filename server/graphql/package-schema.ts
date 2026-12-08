// The admin API's packages: planning, installing, updating and removing them, and exporting what was built here as
// one. Kept apart from type-defs.ts and merged into the schema by buildSchema.
import type { PackageRecord, Services } from '../core/services.ts';
import type { ExportInput } from '../packages/export.ts';
import { PackageAction, PackageBindingSource, PackageEntityKind } from '../packages/plan.ts';
import { type PlanSlot, summarizePlan } from '../packages/summary.ts';

/** The package types, and their fields on Query and Mutation. */
export const PACKAGE_TYPE_DEFS = /* GraphQL */ `
  "A package installed from a git repository or a local directory."
  type Package {
    id: ID!
    name: String!
    version: String!
    description: String!
    "Where it was installed from, as given."
    source: String!
    "The ref asked for; null for a local directory."
    ref: String
    "The commit the ref resolved to; null for a local directory."
    commit: String
    "The manifest, as installed."
    manifest: JSON!
    bindings: [PackageBinding!]!
    "ISO 8601."
    installedAt: String!
    "ISO 8601."
    updatedAt: String!
  }

  "A slot of an installed package and the upstream it is bound to."
  type PackageBinding {
    slot: String!
    "The id of the upstream it was bound to, kept when that upstream is gone."
    upstreamId: ID!
    "Null when the upstream is gone."
    upstream: Upstream
  }

  "The kinds of thing a package makes."
  enum PackageEntityKind {
    GRAPH
    CONCEPT
    "A wiring override for one source of one of the package's graphs."
    WIRING
    MODULE
    PAGE
  }

  "What a plan does with one thing."
  enum PackageAction {
    CREATE
    UPDATE
    UNCHANGED
    "The package made it, and its new version no longer has it."
    DELETE
  }

  "How the planner picked a slot's upstream, in the order it tries them."
  enum PackageBindingSource {
    "The binding asked for."
    GIVEN
    "The binding the installed package has."
    STORED
    "Guessed: an upstream named as the slot's suggestion."
    SUGGESTED
    "Guessed: an upstream named as the slot's key."
    SLOT_NAME
    "Not bound."
    NONE
  }

  "What a package suggests binding a slot to. Header names only: a package never carries a credential."
  type PackageSlotSuggestion {
    name: String
    url: String
    kind: String
    headers: [String!]!
  }

  "One slot of a planned package: the upstream it would be bound to, and what that upstream lacks."
  type PackageSlotPlan {
    key: String!
    description: String!
    "Schema coordinates (Type.field) the bound upstream must have."
    requires: [String!]!
    "Null when it is not bound."
    upstream: Upstream
    "How the upstream was picked."
    bindingSource: PackageBindingSource!
    "The required coordinates the bound upstream's schema lacks."
    missing: [String!]!
    "What blocks the install."
    problems: [String!]!
    "What does not, such as an upstream with no cached schema."
    warnings: [String!]!
    suggest: PackageSlotSuggestion
  }

  "One thing a plan creates, updates, leaves alone or deletes."
  type PackageChange {
    kind: PackageEntityKind!
    key: String!
    name: String!
    action: PackageAction!
    "A module edited since the package last wrote it: applying overwrites the edit."
    locallyModified: Boolean!
    "A module's compile against the bound schemas."
    compileErrors: [CompileError!]!
    "A concept's problems."
    problems: [String!]!
  }

  "What installing or updating a package would do."
  type PackagePlan {
    name: String!
    version: String!
    description: String!
    source: String!
    ref: String
    commit: String
    "Null for a first install."
    installedVersion: String
    installedCommit: String
    "The ref the installed package was fetched at; null for a first install or a local directory."
    installedRef: String
    "True when nothing in problems blocks it."
    canApply: Boolean!
    slots: [PackageSlotPlan!]!
    changes: [PackageChange!]!
    problems: [String!]!
  }

  "What an install or update did."
  type PackageInstall {
    package: Package!
    "The plan it applied."
    plan: PackagePlan!
  }

  "One file of an exported package."
  type PackageFile {
    "From the package's root."
    path: String!
    content: String!
  }

  "An exported package."
  type PackageExport {
    "The package's name, as its manifest has it."
    name: String!
    "Its version, as its manifest has it."
    version: String!
    manifest: JSON!
    files: [PackageFile!]!
    "The files as a .tar.gz under <name>/, base64-encoded, for a download."
    archiveBase64: String!
  }

  "Binds one slot: to an upstream's id or name."
  input PackageBindingInput {
    slot: String!
    upstream: String!
  }

  input ExportPackageInput {
    "Lowercase letters and digits joined by dashes."
    name: String!
    "Left out, 0.1.0."
    version: String
    description: String
    "Module ids or slugs."
    modules: [String!]
    "Page slugs; the modules on them are exported too."
    pages: [String!]
    "Concept ids."
    concepts: [ID!]
  }

  extend type Query {
    "Every installed package, by name."
    packages: [Package!]!
    package(name: String!): Package
    "Fetches a package and says what installing it would do, without writing anything. source is a github.com URL, github:<owner>/<repo>[/<path>]@<ref>, file:<dir> outside production, or an installed package's name to plan its update. A slot left out of bindings keeps its binding, or binds to the upstream its suggestion names."
    planPackage(source: String!, ref: String, bindings: [PackageBindingInput!]): PackagePlan!
  }

  extend type Mutation {
    "Installs a package, or updates the installed one with its name. Refused with BAD_USER_INPUT and extensions.problems while its plan has problems. Its modules run in the browser of everyone who opens Symphony."
    installPackage(source: String!, ref: String, bindings: [PackageBindingInput!]): PackageInstall!
    "Updates an installed package from where it was installed, at its ref or a new one."
    updatePackage(name: String!, ref: String, bindings: [PackageBindingInput!]): PackageInstall!
    "Removes a package and everything it made. Its upstreams stay."
    uninstallPackage(name: String!): Boolean!
    "Turns modules, pages and concepts into a package's files."
    exportPackage(input: ExportPackageInput!): PackageExport!
  }
`;

/** The bindings argument, as the API takes it. */
type BindingArgs = { slot: string; upstream: string }[] | null | undefined;

/**
 * Turns the bindings argument into a map.
 *
 * @param bindings - The list given.
 * @returns Slot key to upstream id or name.
 */
function bindingsOf(bindings: BindingArgs): Record<string, string> {
  return Object.fromEntries((bindings ?? []).map((binding) => [binding.slot, binding.upstream]));
}

/** Each vocabulary value, by its name in the API. */
const ENTITY_KINDS = {
  GRAPH: PackageEntityKind.Graph,
  CONCEPT: PackageEntityKind.Concept,
  WIRING: PackageEntityKind.Wiring,
  MODULE: PackageEntityKind.Module,
  PAGE: PackageEntityKind.Page,
};
const ACTIONS = {
  CREATE: PackageAction.Create,
  UPDATE: PackageAction.Update,
  UNCHANGED: PackageAction.Unchanged,
  DELETE: PackageAction.Delete,
};
const BINDING_SOURCES = {
  GIVEN: PackageBindingSource.Given,
  STORED: PackageBindingSource.Stored,
  SUGGESTED: PackageBindingSource.Suggested,
  SLOT_NAME: PackageBindingSource.SlotName,
  NONE: PackageBindingSource.None,
};

/**
 * Adds the package resolvers to the others, for createSchema to merge.
 *
 * @typeParam R - The other resolvers' type.
 * @param resolvers - The other resolver maps.
 * @returns Them and the package resolvers.
 */
export function withPackageResolvers<R extends object[]>(resolvers: R): [...R, ReturnType<typeof packageResolvers>] {
  return [...resolvers, packageResolvers()];
}

/**
 * Builds the package resolvers.
 *
 * @returns Resolvers for the types and root fields in PACKAGE_TYPE_DEFS.
 */
function packageResolvers() {
  return {
    Query: {
      packages: (_: unknown, _args: unknown, ctx: Services) => ctx.packages.list(),
      package: (_: unknown, args: { name: string }, ctx: Services) => ctx.packages.find(args.name),
      planPackage: async (
        _: unknown,
        args: { source: string; ref?: string | null; bindings?: BindingArgs },
        ctx: Services,
      ) =>
        summarizePlan(
          await ctx.packages.plan({ source: args.source, ref: args.ref ?? null, bindings: bindingsOf(args.bindings) }),
        ),
    },
    Mutation: {
      installPackage: async (
        _: unknown,
        args: { source: string; ref?: string | null; bindings?: BindingArgs },
        ctx: Services,
      ) => {
        const applied = await ctx.packages.install({
          source: args.source,
          ref: args.ref ?? null,
          bindings: bindingsOf(args.bindings),
        });
        return { package: applied.package, plan: summarizePlan(applied.plan) };
      },
      updatePackage: async (
        _: unknown,
        args: { name: string; ref?: string | null; bindings?: BindingArgs },
        ctx: Services,
      ) => {
        const applied = await ctx.packages.update({
          name: args.name,
          ref: args.ref ?? null,
          bindings: bindingsOf(args.bindings),
        });
        return { package: applied.package, plan: summarizePlan(applied.plan) };
      },
      uninstallPackage: (_: unknown, args: { name: string }, ctx: Services) => ctx.packages.uninstall(args.name),
      exportPackage: async (
        _: unknown,
        args: {
          input: { name: string; version?: string | null; description?: string | null } & Partial<
            Record<'modules' | 'pages' | 'concepts', string[] | null>
          >;
        },
        ctx: Services,
      ) => {
        const { name, version, description, modules, pages, concepts } = args.input;
        const input: ExportInput = {
          name,
          ...(version == null ? {} : { version }),
          ...(description == null ? {} : { description }),
          ...(modules == null ? {} : { modules }),
          ...(pages == null ? {} : { pages }),
          ...(concepts == null ? {} : { concepts }),
        };
        const exported = await ctx.packages.export(input);
        return {
          name: exported.manifest.name,
          version: exported.manifest.version,
          manifest: exported.manifest,
          files: exported.files,
          archiveBase64: exported.archive.toString('base64'),
        };
      },
    },
    PackageEntityKind: ENTITY_KINDS,
    PackageAction: ACTIONS,
    PackageBindingSource: BINDING_SOURCES,
    Package: {
      bindings: (record: PackageRecord) =>
        Object.entries(record.bindings).map(([slot, upstreamId]) => ({ slot, upstreamId })),
      installedAt: (record: PackageRecord) => record.createdAt.toISOString(),
      updatedAt: (record: PackageRecord) => record.updatedAt.toISOString(),
    },
    PackageBinding: {
      upstream: (binding: { upstreamId: string }, _args: unknown, ctx: Services) =>
        ctx.upstreams.find(binding.upstreamId),
    },
    PackageSlotPlan: {
      upstream: (slot: PlanSlot, _args: unknown, ctx: Services) =>
        slot.upstreamId === null ? null : ctx.upstreams.find(slot.upstreamId),
    },
  };
}
