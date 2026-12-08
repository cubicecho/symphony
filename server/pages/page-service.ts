// The pages and the modules placed on them. Items keep their place as an integer that is renumbered
// on every move, so places stay 0..n-1 with no gaps.

import { badInput, notFound } from '@cubicecho/server-kit/graphql';
import { asc, count, eq } from 'drizzle-orm';
import { UUID_PATTERN } from '../core/consts.ts';
import { LAYOUT_DEFAULTS, type LayoutSettings } from '../core/defaults.ts';
import { HOME_SLUG, type PackageOwner, type Page, type PageLayout, type PageService } from '../core/services.ts';
import { freeSlug, isSlug, slugOf } from '../core/slug.ts';
import type { Database } from '../db/client.ts';
import { items, modules, pages } from '../db/schema.ts';

const HOME_TITLE = 'Home';
const MAX_TITLE_CHARS = 60;
/** A page's slug is in its URL, so it is kept as short as a title. */
const MAX_SLUG_CHARS = 60;
/** The two directions an item moves in. */
const MOVE_OFFSETS = [-1, 1];

type ItemRow = typeof items.$inferSelect;

/** A page to write, checked. */
export interface PageWrite {
  slug: string;
  title: string;
  /** Left out, an existing page keeps its layout and a new one is a grid. */
  layout?: PageLayout;
  /** Whether the page is new, and goes last. */
  isNew: boolean;
  /** The package it is written for; left out, the row's owner stays as it is. */
  owner?: PackageOwner;
}

/** A module placed on a page, checked. */
export interface ItemWrite {
  moduleId: string;
  columnSpan: number;
  fullWidth: boolean;
}

/**
 * Writes a page, adding a new one last. It checks nothing: the caller has.
 *
 * @param db - The database, or a transaction open on it.
 * @param write - The page.
 */
export async function writePage(db: Database, write: PageWrite): Promise<void> {
  const { slug, title, owner } = write;
  const layout = write.layout === undefined ? {} : { layout: write.layout };
  if (write.isNew === false) {
    await db
      .update(pages)
      .set({ title, ...layout, ...owner })
      .where(eq(pages.slug, slug));
    return;
  }
  const [counted] = await db.select({ count: count() }).from(pages);
  await db.insert(pages).values({ slug, title, ...layout, position: counted?.count ?? 0, ...owner });
}

/**
 * Places modules on a page, in order from a position.
 *
 * @param db - The database, or a transaction open on it.
 * @param pageSlug - The page.
 * @param placed - The modules, checked.
 * @param firstPosition - The first one's position.
 */
export async function insertItems(
  db: Database,
  pageSlug: string,
  placed: readonly ItemWrite[],
  firstPosition: number,
): Promise<void> {
  if (placed.length === 0) {
    return;
  }
  await db.insert(items).values(placed.map((item, index) => ({ ...item, pageSlug, position: firstPosition + index })));
}

/**
 * Replaces everything on a page with the modules given.
 *
 * @param db - The database, or a transaction open on it.
 * @param pageSlug - The page.
 * @param placed - The modules, checked, in order.
 */
export async function replaceItems(db: Database, pageSlug: string, placed: readonly ItemWrite[]): Promise<void> {
  await db.delete(items).where(eq(items.pageSlug, pageSlug));
  await insertItems(db, pageSlug, placed, 0);
}

/**
 * Removes a page and everything placed on it. It checks nothing: the caller keeps Home.
 *
 * @param db - The database, or a transaction open on it.
 * @param slug - The page.
 * @returns Whether there was one to remove.
 */
export async function removePage(db: Database, slug: string): Promise<boolean> {
  const removed = await db.delete(pages).where(eq(pages.slug, slug)).returning({ slug: pages.slug });
  return removed.length > 0;
}

/**
 * Builds the page service.
 *
 * @param deps - The database.
 * @param [overrides] - Layout settings to replace.
 * @returns The service.
 */
export function createPageService(deps: { db: Database }, overrides: Partial<LayoutSettings> = {}): PageService {
  const settings = { ...LAYOUT_DEFAULTS, ...overrides };
  const { db } = deps;

  /** Makes sure Home exists. Runs before every read, so a fresh database needs no seeding step. */
  const ensureHome = async (): Promise<void> => {
    await db.insert(pages).values({ slug: HOME_SLUG, title: HOME_TITLE, position: 0 }).onConflictDoNothing();
  };

  /**
   * Reads one page with its items.
   *
   * @param slug - The page.
   * @returns The page, or null.
   */
  const readPage = async (slug: string): Promise<Page | null> => {
    await ensureHome();
    const [row] = await db.select().from(pages).where(eq(pages.slug, slug));
    if (row === undefined) {
      return null;
    }
    const rows = await db.select().from(items).where(eq(items.pageSlug, slug)).orderBy(asc(items.position));
    return {
      slug: row.slug,
      title: row.title,
      layout: row.layout,
      items: rows.map((item) => ({
        id: item.id,
        moduleId: item.moduleId,
        columnSpan: item.columnSpan,
        fullWidth: item.fullWidth,
      })),
    };
  };

  /**
   * Reads a page that must exist.
   *
   * @param slug - The page.
   * @returns The page.
   * @throws NOT_FOUND.
   */
  const requirePage = async (slug: string): Promise<Page> => {
    const page = await readPage(slug);
    if (page === null) {
      throw notFound(`There is no page "${slug}".`);
    }
    return page;
  };

  /**
   * Checks and trims a page's title.
   *
   * @param title - What the caller gave.
   * @returns The title, trimmed.
   * @throws BAD_USER_INPUT when it is empty or too long.
   */
  const cleanTitle = (title: string): string => {
    const clean = title.trim();
    const isValid = clean !== '' && clean.length <= MAX_TITLE_CHARS;
    if (isValid === false) {
      throw badInput(`A page's title is 1–${MAX_TITLE_CHARS} characters.`);
    }
    return clean;
  };

  /**
   * Checks a slug a caller chose.
   *
   * @param slug - What the caller gave.
   * @returns The same.
   * @throws BAD_USER_INPUT when it is not a slug, or too long.
   */
  const checkSlug = (slug: string): string => {
    const isValid = isSlug(slug) && slug.length <= MAX_SLUG_CHARS;
    if (isValid === false) {
      throw badInput(
        `A page's slug is 1–${MAX_SLUG_CHARS} lower-case letters and digits, in words joined by dashes, such as "sales-overview".`,
      );
    }
    return slug;
  };

  /**
   * Adds a page last.
   *
   * @param slug - Its slug, free and checked.
   * @param title - Its title, checked.
   * @param [layout] - Its layout; left out, a grid.
   * @returns The page.
   */
  const insertPage = async (slug: string, title: string, layout?: PageLayout): Promise<Page> => {
    await writePage(db, { slug, title, isNew: true, ...(layout === undefined ? {} : { layout }) });
    return requirePage(slug);
  };

  /**
   * Adds a page last, slugged from its title.
   *
   * @param title - What the caller gave.
   * @param [layout] - Its layout; left out, a grid.
   * @returns The page.
   * @throws BAD_USER_INPUT for a bad title.
   */
  const insertTitled = async (title: string, layout?: PageLayout): Promise<Page> => {
    const clean = cleanTitle(title);
    await ensureHome();
    const existing = await db.select({ slug: pages.slug }).from(pages);
    const taken = new Set(existing.map((row) => row.slug));
    return insertPage(freeSlug(slugOf(clean, 'page', MAX_SLUG_CHARS), taken, MAX_SLUG_CHARS), clean, layout);
  };

  /**
   * Finds a module by id or slug.
   *
   * @param idOrSlug - Either.
   * @returns Its id.
   * @throws NOT_FOUND.
   */
  const requireModuleId = async (idOrSlug: string): Promise<string> => {
    const column = UUID_PATTERN.test(idOrSlug) ? modules.id : modules.slug;
    const [module] = await db.select({ id: modules.id }).from(modules).where(eq(column, idOrSlug));
    if (module === undefined) {
      throw notFound(`There is no module ${idOrSlug}.`);
    }
    return module.id;
  };

  /**
   * Reads an item that must exist.
   *
   * @param id - The item.
   * @returns Its row.
   * @throws NOT_FOUND.
   */
  const requireItem = async (id: string): Promise<ItemRow> => {
    const isId = UUID_PATTERN.test(id);
    const [row] = isId ? await db.select().from(items).where(eq(items.id, id)) : [];
    if (row === undefined) {
      throw notFound(`There is no item ${id}.`);
    }
    return row;
  };

  /**
   * Checks a width.
   *
   * @param columnSpan - Columns asked for.
   * @returns The same.
   * @throws BAD_USER_INPUT when it is outside 1..maxColumns.
   */
  const checkSpan = (columnSpan: number): number => {
    const isValid = Number.isInteger(columnSpan) && columnSpan >= 1 && columnSpan <= settings.maxColumns;
    if (isValid === false) {
      throw badInput(`An item is 1 to ${settings.maxColumns} columns wide.`);
    }
    return columnSpan;
  };

  /**
   * Writes a page's items back in a new order, numbering them from 0.
   *
   * @param ordered - The item ids in their new order.
   */
  const renumber = async (ordered: readonly string[]): Promise<void> => {
    await db.transaction(async (tx) => {
      for (const [position, id] of ordered.entries()) {
        await tx.update(items).set({ position }).where(eq(items.id, id));
      }
    });
  };

  const service: PageService = {
    list: async () => {
      await ensureHome();
      const rows = await db.select().from(pages).orderBy(asc(pages.position), asc(pages.title));
      const all = await Promise.all(rows.map((row) => requirePage(row.slug)));
      return all.sort((a, b) => Number(b.slug === HOME_SLUG) - Number(a.slug === HOME_SLUG));
    },

    find: readPage,

    add: (title) => insertTitled(title),

    save: async (input) => {
      const { layout } = input;
      const title = cleanTitle(input.title);
      if (input.slug === undefined) {
        return insertTitled(title, layout);
      }
      const slug = checkSlug(input.slug);
      const existing = await readPage(slug);
      if (existing === null) {
        return insertPage(slug, title, layout);
      }
      await writePage(db, { slug, title, isNew: false, ...(layout === undefined ? {} : { layout }) });
      return requirePage(slug);
    },

    remove: async (slug) => {
      if (slug === HOME_SLUG) {
        throw badInput("Home can't be deleted.");
      }
      return db.transaction((tx) => removePage(tx, slug));
    },

    addItem: async (input) => {
      const page = await requirePage(input.pageSlug);
      const moduleId = await requireModuleId(input.moduleId);
      const columnSpan = checkSpan(input.columnSpan ?? settings.newItemColumns);
      const item = { moduleId, columnSpan, fullWidth: input.fullWidth ?? false };
      await insertItems(db, page.slug, [item], page.items.length);
      return requirePage(page.slug);
    },

    updateItem: async (input) => {
      const row = await requireItem(input.id);
      await db
        .update(items)
        .set({ columnSpan: checkSpan(input.columnSpan), fullWidth: input.fullWidth })
        .where(eq(items.id, row.id));
      return requirePage(row.pageSlug);
    },

    moveItem: async (id, offset) => {
      if (MOVE_OFFSETS.includes(offset) === false) {
        throw badInput('An item moves one place at a time: offset is -1 or 1.');
      }
      const row = await requireItem(id);
      const page = await requirePage(row.pageSlug);
      const ids = page.items.map((item) => item.id);
      const from = ids.indexOf(row.id);
      const to = from + offset;
      const isInside = to >= 0 && to < ids.length;
      if (isInside) {
        [ids[from], ids[to]] = [ids[to] ?? row.id, row.id];
        await renumber(ids);
      }
      return requirePage(row.pageSlug);
    },

    removeItem: async (id) => {
      const row = await requireItem(id);
      await db.delete(items).where(eq(items.id, row.id));
      const page = await requirePage(row.pageSlug);
      await renumber(page.items.map((item) => item.id));
      return requirePage(row.pageSlug);
    },
  };
  return service;
}
