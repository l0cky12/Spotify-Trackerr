import type { DatabaseSync } from 'node:sqlite';

const key = (prefix = '') => `${prefix}user_id, ${prefix}artist_id, ${prefix}track_id, IFNULL(${prefix}album_id, '')`;
const KEY = key();
const SAME_AS_OLD = `(${KEY}) = (${key('OLD.')})`;

/** True for a play with a fractional length. ms_played has INTEGER affinity, so SQLite stores a whole number as an integer. */
export const FRACTIONAL = (ms: string) => `typeof(${ms}) = 'real'`;

const FRACTIONAL_INDEX = { plays_fractional: `CREATE INDEX plays_fractional ON plays (user_id) WHERE ${FRACTIONAL('ms_played')}` };

const TABLE = {
	play_totals: `CREATE TABLE play_totals (
	user_id INTEGER NOT NULL,
	track_id INTEGER NOT NULL,
	album_id INTEGER,
	artist_id INTEGER NOT NULL,
	plays INTEGER NOT NULL,
	ms INTEGER NOT NULL,
	first INTEGER NOT NULL,
	last INTEGER NOT NULL
)`,
	play_totals_key: `CREATE UNIQUE INDEX play_totals_key ON play_totals (${KEY})`
};

const ADD_NEW = `INSERT INTO play_totals VALUES (NEW.user_id, NEW.track_id, NEW.album_id, NEW.artist_id, 1, NEW.ms_played, NEW.played_at, NEW.played_at)
		ON CONFLICT (${KEY})
		DO UPDATE SET plays = plays + 1, ms = ms + excluded.ms, first = MIN(first, excluded.first), last = MAX(last, excluded.last);`;

// Float sums depend on order and leave residue on subtraction, so stats skip the rollup for any user with a fractional
// play (plays_fractional). Totals then only need to be exact for whole plays: removing a fractional play re-sums its
// key, so the total is exact again once the key's last fractional play is gone.
const REMOVE_OLD = `DELETE FROM play_totals WHERE ${SAME_AS_OLD} AND plays = 1;
	UPDATE play_totals SET plays = plays - 1,
		ms = IIF(${FRACTIONAL('OLD.ms_played')},
			(SELECT SUM(ms_played) FROM plays INDEXED BY plays_user_track WHERE ${SAME_AS_OLD} AND id <> OLD.id), ms - OLD.ms_played),
		first = IIF(OLD.played_at > first, first, (SELECT MIN(played_at) FROM plays INDEXED BY plays_user_track WHERE ${SAME_AS_OLD})),
		last = IIF(OLD.played_at < last, last, (SELECT MAX(played_at) FROM plays INDEXED BY plays_user_track WHERE ${SAME_AS_OLD}))
		WHERE ${SAME_AS_OLD};`;

const TRIGGERS = {
	play_totals_insert: `CREATE TRIGGER play_totals_insert AFTER INSERT ON plays BEGIN
	${ADD_NEW}
END`,
	play_totals_delete: `CREATE TRIGGER play_totals_delete AFTER DELETE ON plays BEGIN
	${REMOVE_OLD}
END`,
	play_totals_update: `CREATE TRIGGER play_totals_update AFTER UPDATE OF user_id, track_id, album_id, artist_id, played_at, ms_played ON plays BEGIN
	${REMOVE_OLD}
	${ADD_NEW}
END`
};

// sqlite_master keeps this exact text, which is how ensurePlayTotals tells the current schema from a missing or old one.
const SCHEMA = { ...TABLE, ...FRACTIONAL_INDEX, ...TRIGGERS };

const REBUILD = [
	...Object.keys(TRIGGERS).map((name) => `DROP TRIGGER IF EXISTS ${name}`),
	'DROP TABLE IF EXISTS play_totals',
	'DROP INDEX IF EXISTS plays_fractional',
	...Object.values(TABLE),
	...Object.values(FRACTIONAL_INDEX),
	`INSERT INTO play_totals SELECT user_id, track_id, album_id, artist_id, COUNT(*), SUM(ms_played), MIN(played_at), MAX(played_at)
		FROM plays GROUP BY ${KEY} ORDER BY ${KEY}`,
	...Object.values(TRIGGERS)
].join(';\n');

export function ensurePlayTotals(db: DatabaseSync) {
	const have = db.prepare("SELECT name, sql FROM sqlite_master WHERE tbl_name IN ('plays', 'play_totals')").all() as { name: string; sql: string }[];
	const current = new Map(have.map((x) => [x.name, x.sql]));
	if (Object.entries(SCHEMA).every(([name, sql]) => current.get(name) === sql)) return;
	db.exec('BEGIN');
	try {
		db.exec(REBUILD);
		db.exec('COMMIT');
	} catch (e) {
		if (db.isTransaction) db.exec('ROLLBACK');
		throw e;
	}
}
