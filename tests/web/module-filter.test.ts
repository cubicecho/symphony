import { graphChoicesOf, matchesFilter } from '../../web/src/modules/module-filter.ts';

const ORDERS = { name: 'Order table', description: 'Recent orders', upstreams: [{ name: 'orders' }] };
const SHOP = { name: 'Shop overview', description: '', upstreams: [{ name: 'shop' }, { name: 'orders' }] };
const WEATHER = { name: 'Forecast', description: 'Next five days', upstreams: [{ name: 'weather' }] };

describe('graphChoicesOf', () => {
  it('lists each name once, the graphs first, each run sorted', () => {
    const modules = [
      {
        upstreams: [
          { name: 'weather', builtIn: false },
          { name: 'work', builtIn: true },
        ],
      },
      {
        upstreams: [
          { name: 'orders', builtIn: false },
          { name: 'unified', builtIn: true },
        ],
      },
      { upstreams: [{ name: 'orders', builtIn: false }] },
    ];
    expect(graphChoicesOf(modules)).toEqual([
      { name: 'unified', builtIn: true },
      { name: 'work', builtIn: true },
      { name: 'orders', builtIn: false },
      { name: 'weather', builtIn: false },
    ]);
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
