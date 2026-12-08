import { createFileRoute } from '@tanstack/react-router';
import { PackagesView } from '@/packages/packages-view';

export const Route = createFileRoute('/packages')({ component: PackagesView });
