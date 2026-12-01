import { createFileRoute } from '@tanstack/react-router';
import { GraphsView } from '@/graphs/graphs-view';

export const Route = createFileRoute('/graphs')({ component: GraphsView });
