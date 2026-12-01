import pg from 'pg';
import { openDatabase } from '../../server/db/client.ts';

/** A server nothing listens as. The pool connects only when queried. */
const UNREACHABLE = 'postgres://u:p@127.0.0.1:1/db';

describe('a connection that drops while idle', () => {
  it('is logged, and does not end the process', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const end = vi.spyOn(pg.Pool.prototype, 'end');
    try {
      const opened = openDatabase({ databaseUrl: UNREACHABLE, dataDir: '' });
      await opened.close();
      const pool = end.mock.contexts[0] as pg.Pool;
      pool.emit('error', new Error('terminating connection'));
      expect(warn).toHaveBeenCalledWith('[db] an idle connection dropped: terminating connection');
    } finally {
      vi.restoreAllMocks();
    }
  });
});
