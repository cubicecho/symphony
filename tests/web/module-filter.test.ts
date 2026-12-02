import { graphNamesOf, matchesFilter, toggleGraph } from '../../web/src/modules/module-filter.ts';

const ORDERS = { name: 'Order table', description: 'Recent orders', upstreams: [{ name: 'orders' }] };
const SHOP = { name: 'Shop overview', description: '', upstreams: [{ name: 'shop' }, { name: 'orders' }] };
const WEATHER = { name: 'Forecast', description: 'Next five days', upstreams: [{ name: 'weather' }] };

describe('graphNamesOf', () => {
  it('lists each name once, sorted', () => {
    expect(graphNamesOf([SHOP, WEATHER, ORDERS])).toEqual(['orders', 'shop', 'weather']);
  });
});

describe('matchesFilter', () => {
  it('passes everything when nothing is typed or chosen', () => {
    for (const module of [ORDERS, SHOP, WEATHER]) {
      expect(matchesFilter(module, { text: '  ', graphs: [] })).toBe(true);
    }
  });

  it('keeps a module that reads any chosen graph', () => {
    const filter = { text: '', graphs: ['shop', 'weather'] };
    expect([ORDERS, SHOP, WEATHER].filter((module) => matchesFilter(module, filter))).toEqual([SHOP, WEATHER]);
  });

  it('matches every typed word against name, description and graphs, ignoring case', () => {
    expect(matchesFilter(ORDERS, { text: 'ORDER recent', graphs: [] })).toBe(true);
    expect(matchesFilter(SHOP, { text: 'shop orders', graphs: [] })).toBe(true);
    expect(matchesFilter(WEATHER, { text: 'five weeks', graphs: [] })).toBe(false);
  });

  it('needs both the text and a chosen graph', () => {
    expect(matchesFilter(ORDERS, { text: 'order', graphs: ['weather'] })).toBe(false);
  });
});

describe('toggleGraph', () => {
  it('adds a name, and takes it out again', () => {
    expect(toggleGraph(['shop'], 'orders')).toEqual(['shop', 'orders']);
    expect(toggleGraph(['shop', 'orders'], 'shop')).toEqual(['orders']);
  });
});
