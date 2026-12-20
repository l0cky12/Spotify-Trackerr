import type { DatabaseSync } from 'node:sqlite';

const key = (prefix = '') => `${prefix}user_id, ${prefix}track_id, IFNULL(${prefix}album_id, -1), ${prefix}artist_id`;
const KEY = key();
const sameKey = (r: 'NEW' | 'OLD') => `(${KEY}) = (${key(`${r}.`)})`;

const TABLE = `DROP TABLE IF EXISTS play_totals;
CREATE TABLE play_totals (
	user_id INTEGER NOT NULL,
	track_id INTEGER NOT NULL,
	album_id INTEGER,
	artist_id INTEGER NOT NULL,
	plays INTEGER NOT NULL,
	ms INTEGER NOT NULL,
	first INTEGER NOT NULL,
	last INTEGER NOT NULL
);
CREATE UNIQUE INDEX play_totals_key ON play_totals (${KEY});`;

const add = (r: 'NEW' | 'OLD') => `INSERT INTO play_totals VALUES (${r}.user_id, ${r}.track_id, ${r}.album_id, ${r}.artist_id, 1, ${r}.ms_played, ${r}.played_at, ${r}.played_at)
		ON CONFLICT (${KEY})
		DO UPDATE SET plays = plays + 1, ms = ms + excluded.ms, first = MIN(first, excluded.first), last = MAX(last, excluded.last);`;

const removeGone = (r: 'NEW' | 'OLD') => `DELETE FROM play_totals WHERE ${sameKey(r)} AND plays = 1;
	UPDATE play_totals SET plays = plays - 1, ms = ms - ${r}.ms_played,
		first = IIF(${r}.played_at > first, first, (SELECT MIN(played_at) FROM plays INDEXED BY plays_user_track WHERE ${sameKey(r)})),
		last = IIF(${r}.played_at < last, last, (SELECT MAX(played_at) FROM plays INDEXED BY plays_user_track WHERE ${sameKey(r)}))
		WHERE ${sameKey(r)};`;

// sqlite_master keeps this exact text, which is how ensurePlayTotals tells current triggers from missing or old ones.
const TRIGGERS = {
	play_totals_insert: `CREATE TRIGGER play_totals_insert AFTER INSERT ON plays BEGIN
	${add('NEW')}
END`,
	play_totals_delete: `CREATE TRIGGER play_totals_delete AFTER DELETE ON plays BEGIN
	${removeGone('OLD')}
END`,
	play_totals_update: `CREATE TRIGGER play_totals_update AFTER UPDATE OF user_id, track_id, album_id, artist_id, played_at, ms_played ON plays BEGIN
	${removeGone('OLD')}
	${add('NEW')}
END`
};

export function ensurePlayTotals(db: DatabaseSync) {
	const have = new Map((db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'plays'").all() as { name: string; sql: string }[]).map((t) => [t.name, t.sql]));
	if (Object.entries(TRIGGERS).every(([name, sql]) => have.get(name) === sql)) return;
	db.exec('BEGIN');
	try {
		for (const name of Object.keys(TRIGGERS)) db.exec(`DROP TRIGGER IF EXISTS ${name}`);
		db.exec(`${TABLE}
			INSERT INTO play_totals SELECT user_id, track_id, album_id, artist_id, COUNT(*), SUM(ms_played), MIN(played_at), MAX(played_at)
				FROM plays GROUP BY user_id, track_id, album_id, artist_id;`);
		for (const sql of Object.values(TRIGGERS)) db.exec(sql);
		db.exec('COMMIT');
	} catch (e) {
		if (db.isTransaction) db.exec('ROLLBACK');
		throw e;
	}
}
