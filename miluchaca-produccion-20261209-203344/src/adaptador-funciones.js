export function adaptarFunciones(db) {

    const tablas = new Set([
        'comunicados',
        'eventos',
        'documentos',
        'consultas'
    ]);

    const identificador = k => {
        if (!/^[a-z_][a-z0-9_]*$/i.test(k)) {
            throw new Error('Identificador invalido');
        }
        return '"' + k + '"';
    };

    async function query(sql, params = []) {

        let m = sql.match(
            /^INSERT INTO (\w+) SET \?(?:, created_at=NOW\(6\))?$/i
        );

        if (m) {
            const tabla = m[1];

            if (!tablas.has(tabla)) {
                throw new Error('Tabla no permitida');
            }

            const entries = Object.entries(params[0]);
            const keys = entries.map(([k]) => identificador(k));
            const vals = entries.map(([,v]) => v);
            const qs = vals.map((_,i) => '$' + (i+1));

            if (sql.includes('created_at=NOW(6)')) {
                keys.push('"created_at"');
                qs.push('CURRENT_TIMESTAMP');
            }

            return db.query(
                'INSERT INTO ' + identificador(tabla) +
                ' (' + keys.join(',') + ')' +
                ' VALUES (' + qs.join(',') + ')' +
                ' RETURNING id',
                vals
            );
        }

        m = sql.match(
            /^UPDATE (\w+) SET \? WHERE id=\?$/i
        );

        if (m) {
            const tabla = m[1];

            if (!tablas.has(tabla)) {
                throw new Error('Tabla no permitida');
            }

            const entries = Object.entries(params[0]);
            const vals = entries.map(([,v]) => v);

            const sets = entries.map(([k],i) =>
                identificador(k) + '=$' + (i+1)
            );

            if (['comunicados','documentos'].includes(tabla)) {
                sets.push('updated_at=CURRENT_TIMESTAMP');
            }

            vals.push(params[1]);

            return db.query(
                'UPDATE ' + identificador(tabla) +
                ' SET ' + sets.join(',') +
                ' WHERE id=$' + vals.length,
                vals
            );
        }

        let indice = 0;

        sql = sql.replace(/\?/g, () => '$' + (++indice));

        if (indice !== params.length) {
            throw new Error(
                'Cantidad de parametros SQL incorrecta'
            );
        }

        return db.query(sql, params);
    }

    return {
        query,
        execute: query
    };
}
