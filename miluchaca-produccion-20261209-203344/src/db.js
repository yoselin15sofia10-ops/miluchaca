import pg from 'pg';
import fs from 'node:fs';
import 'dotenv/config';

const { Pool, types } = pg;

// Conservar fechas como texto
types.setTypeParser(1082, value => value);
types.setTypeParser(1114, value => value);

// Conservar identificadores numericos seguros
types.setTypeParser(20, value => {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : value;
});

const pool = new Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: {
        ca: fs.readFileSync(
            new URL('../supabase-ca.crt', import.meta.url),
            'utf8'
        ),
        rejectUnauthorized: true
    },
    max: 5,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 30000
});

pool.on('error', error => {
    console.error('Error PostgreSQL:', error.message);
});

export const db = {
    async query(sql, params = []) {
        const result = await pool.query(sql, params);

        if (result.command === 'SELECT') {
            return [result.rows, result.fields];
        }

        return [{
            affectedRows: result.rowCount,
            insertId: result.rows[0]?.id ?? null,
            rows: result.rows
        }, result.fields];
    },

    async execute(sql, params = []) {
        return this.query(sql, params);
    },

    async end() {
        await pool.end();
    }
};
