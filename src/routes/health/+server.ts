import { json } from '@sveltejs/kit';
import { sql } from 'drizzle-orm';
import { getDb } from '#lib/server/db/index.ts';
import type { RequestHandler } from './$types';

/** 200 `{ok:true}` when the database answers; 503 with the cause when it does not. */
export const GET: RequestHandler = () => {
	try {
		getDb().get(sql`select 1`);
		return json({ ok: true });
	} catch (error) {
		console.error('Health check failed:', error);
		const message = error instanceof Error ? error.message : String(error);
		return json({ ok: false, error: message }, { status: 503 });
	}
};
