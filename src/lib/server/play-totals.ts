import type { DatabaseSync } from 'node:sqlite';

// play_totals: each person's plays added up per song, album and artist (plays, milliseconds, first and last play).
// It's about a seventh the size of plays, so all-time stats read it instead of every play (see source() in stats.ts).
// Triggers on plays keep it exact through every insert, edit and delete, including ones made by other triggers
// and by deleting a person. This file imports nothing at runtime so a benchmark can load it straight from source.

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
CREATE UNIQUE INDEX play_totals_key ON play_totals (user_id, track_id, IFNULL(album_id, -1), artist_id);`;

/** Matches the play_totals row of play `r`, through play_totals_key. */
const group = (r: 'NEW' | 'OLD') => `user_id = ${r}.user_id AND track_id = ${r}.track_id AND IFNULL(album_id, -1) = IFNULL(${r}.album_id, -1) AND artist_id = ${r}.artist_id`;
/**
 * Matches the plays grouped with play `r`. The + keeps SQLite on plays_user_track, which ends in played_at and so
 * finds a MIN or MAX in one step; left to itself it picks plays_user_artist and walks every play of a big artist.
 */
const samePlays = (r: 'NEW' | 'OLD') => `user_id = ${r}.user_id AND track_id = ${r}.track_id AND +album_id IS ${r}.album_id AND +artist_id = ${r}.artist_id`;

const add = (r: 'NEW' | 'OLD') => `INSERT INTO play_totals VALUES (${r}.user_id, ${r}.track_id, ${r}.album_id, ${r}.artist_id, 1, ${r}.ms_played, ${r}.played_at, ${r}.played_at)
		ON CONFLICT (user_id, track_id, IFNULL(album_id, -1), artist_id)
		DO UPDATE SET plays = plays + 1, ms = ms + excluded.ms, first = MIN(first, excluded.first), last = MAX(last, excluded.last);`;

// Runs after plays changed, so a first or last play that went is looked up again among the plays still there.
const remove = (r: 'NEW' | 'OLD') => `DELETE FROM play_totals WHERE ${group(r)} AND plays = 1;
	UPDATE play_totals SET plays = plays - 1, ms = ms - ${r}.ms_played,
		first = IIF(${r}.played_at > first, first, (SELECT MIN(played_at) FROM plays WHERE ${samePlays(r)})),
		last = IIF(${r}.played_at < last, last, (SELECT MAX(played_at) FROM plays WHERE ${samePlays(r)}))
		WHERE ${group(r)};`;

// sqlite_master keeps this exact text, which is how ensurePlayTotals tells current triggers from missing or old ones.
const TRIGGERS = {
	play_totals_insert: `CREATE TRIGGER play_totals_insert AFTER INSERT ON plays BEGIN
	${add('NEW')}
END`,
	play_totals_delete: `CREATE TRIGGER play_totals_delete AFTER DELETE ON plays BEGIN
	${remove('OLD')}
END`,
	play_totals_update: `CREATE TRIGGER play_totals_update AFTER UPDATE OF user_id, track_id, album_id, artist_id, played_at, ms_played ON plays BEGIN
	${remove('OLD')}
	${add('NEW')}
END`
};

/**
 * Makes play_totals exact. When every trigger is in place as written above, they have kept the table exact since
 * they were made, so this does nothing. Otherwise (a new database, a schema change, or the plays rebuild in db.ts,
 * which drops the triggers with the old table) it rebuilds the table from plays and remakes the triggers in one
 * transaction. Run it after every migration that touches plays.
 */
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
