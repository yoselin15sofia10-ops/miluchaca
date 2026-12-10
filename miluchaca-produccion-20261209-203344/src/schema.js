export const TABLAS = [
    'admin_users',
    'comunicados',
    'configuracion',
    'consultas',
    'docentes',
    'documentos',
    'eventos',
    'galeria',
    'noticias',
    'portadas'
];

export async function asegurarEsquema(db) {
    const [rows] = await db.query(`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public'
    `);

    const existentes = new Set(
        rows.map(row => row.table_name)
    );

    const faltantes = TABLAS.filter(
        tabla => !existentes.has(tabla)
    );

    if (faltantes.length) {
        throw new Error(
            'Tablas faltantes: ' + faltantes.join(', ')
        );
    }

    console.log('Esquema PostgreSQL verificado: 10 tablas');
}
