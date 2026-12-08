import {
  keepPreviousData,
  type QueryClient,
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  ExportChoicesDocument,
  ExportPackageDocument,
  type ExportPackageInput,
  InstallPackageDocument,
  type PackageFieldsFragment,
  type PackagePlanFieldsFragment,
  PackagesDocument,
  PlanPackageDocument,
  UninstallPackageDocument,
  UpdatePackageDocument,
} from '@/__generated__/graphql';
import { UNIFIED_KEY } from '@/concepts/use-concepts';
import { request } from '@/core/gql';
import { MODULES_KEY } from '@/modules/use-modules';
import { PAGES_KEY } from '@/pages/use-pages';
import { UPSTREAMS_KEY } from '@/upstreams/use-upstreams';
import type { PlanRequest } from './package-plan.ts';

/** An installed package as the app holds it. */
export type Package = PackageFieldsFragment;
/** What installing or updating a package would do. */
export type PackagePlan = PackagePlanFieldsFragment;
/** One slot of a plan. */
export type PackageSlotPlan = PackagePlan['slots'][number];
/** One thing a plan creates, updates, leaves alone or deletes. */
export type PackageChange = PackagePlan['changes'][number];

/** The installed packages, and the plans fetched for them. */
const PACKAGES_KEY = ['packages'] as const;
const EXPORT_CHOICES_KEY = [...PACKAGES_KEY, 'export-choices'] as const;

/**
 * Every installed package.
 *
 * @returns The query.
 */
export function usePackages() {
  return useQuery({ queryKey: PACKAGES_KEY, queryFn: async () => (await request(PackagesDocument)).packages });
}

/**
 * What installing or updating a package would do, fetched again whenever the request changes.
 *
 * @param planned - What to plan, or undefined before the first preview.
 * @returns The query; while a new plan loads it keeps showing the last one.
 */
export function usePackagePlan(planned: PlanRequest | undefined) {
  return useQuery({
    queryKey: [...PACKAGES_KEY, 'plan', planned],
    queryFn: planned === undefined ? skipToken : async () => (await request(PlanPackageDocument, planned)).planPackage,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/**
 * Marks stale everything a package makes or removes: its modules, pages, graphs and concepts, and the list itself.
 *
 * @param client - The query client.
 */
function invalidatePackageWork(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: PACKAGES_KEY });
  void client.invalidateQueries({ queryKey: MODULES_KEY });
  void client.invalidateQueries({ queryKey: PAGES_KEY });
  void client.invalidateQueries({ queryKey: UNIFIED_KEY });
  void client.invalidateQueries({ queryKey: UPSTREAMS_KEY });
}

/**
 * Installs a package, as planned.
 *
 * @returns The mutation, taking the plan request the preview showed.
 */
export function useInstallPackage() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ source, ref, bindings }: PlanRequest) =>
      (await request(InstallPackageDocument, { source, ref, bindings })).installPackage.package,
    onSuccess: () => invalidatePackageWork(client),
  });
}

/**
 * Updates an installed package from where it was installed.
 *
 * @returns The mutation, taking the plan request the preview showed; its source is the package's name.
 */
export function useUpdatePackage() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ source, ref, bindings }: PlanRequest) =>
      (await request(UpdatePackageDocument, { name: source, ref, bindings })).updatePackage.package,
    onSuccess: () => invalidatePackageWork(client),
  });
}

/**
 * Removes a package and everything it made. Its upstreams stay.
 *
 * @returns The mutation, taking the package's name.
 */
export function useUninstallPackage() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (name: string) => (await request(UninstallPackageDocument, { name })).uninstallPackage,
    onSuccess: () => invalidatePackageWork(client),
  });
}

/**
 * The modules, pages and concepts an export can take, fetched only while the export dialog is open.
 *
 * @param enabled - Whether to fetch them now.
 * @returns The query.
 */
export function useExportChoices(enabled: boolean) {
  return useQuery({ queryKey: EXPORT_CHOICES_KEY, queryFn: () => request(ExportChoicesDocument), enabled });
}

/**
 * Turns modules, pages and concepts into a package's files.
 *
 * @returns The mutation, taking what to export and the package's name, version and description.
 */
export function useExportPackage() {
  return useMutation({
    mutationFn: async (input: ExportPackageInput) => (await request(ExportPackageDocument, { input })).exportPackage,
  });
}
