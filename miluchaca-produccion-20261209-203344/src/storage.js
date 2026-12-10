import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';

const url = process.env.SUPABASE_URL;
const secretKey = process.env.SUPABASE_SECRET_KEY;

if (!url || !secretKey) {
    throw new Error('Faltan las credenciales de Supabase Storage');
}

export const supabase = createClient(url, secretKey, {
    auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false
    }
});

export const PUBLIC_BUCKET =
    process.env.SUPABASE_PUBLIC_BUCKET || 'miluchaca-public';

export const PRIVATE_BUCKET =
    process.env.SUPABASE_PRIVATE_BUCKET || 'miluchaca-private';

// Validar rutas de almacenamiento
function validarRuta(ruta) {
    if (
        typeof ruta !== 'string' ||
        !ruta ||
        !/^[a-zA-Z0-9_./-]+$/.test(ruta) ||
        ruta.split('/').some(p => !p || p === '..' || p === '.')
    ) {
        throw new Error('Ruta de almacenamiento no valida');
    }

    return ruta;
}

// Obtener URL publica
export function obtenerUrlPublica(ruta) {
    validarRuta(ruta);

    const { data } = supabase.storage
        .from(PUBLIC_BUCKET)
        .getPublicUrl(ruta);

    return data.publicUrl;
}

// Subir archivo publico
export async function subirPublico(ruta, buffer, tipo) {
    validarRuta(ruta);

    const permitidos = [
        'image/jpeg',
        'image/png',
        'image/webp',
        'image/gif'
    ];

    if (!permitidos.includes(tipo)) {
        throw new Error('Formato de imagen no permitido');
    }

    const { error } = await supabase.storage
        .from(PUBLIC_BUCKET)
        .upload(ruta, buffer, {
            contentType: tipo,
            cacheControl: '3600',
            upsert: false
        });

    if (error) throw new Error(error.message);

    return {
        ruta,
        url: obtenerUrlPublica(ruta)
    };
}

// Subir archivo privado
export async function subirPrivado(ruta, buffer, tipo) {
    validarRuta(ruta);

    const { error } = await supabase.storage
        .from(PRIVATE_BUCKET)
        .upload(ruta, buffer, {
            contentType: tipo,
            cacheControl: '0',
            upsert: false
        });

    if (error) throw new Error(error.message);

    return { ruta };
}

// Descargar archivo privado
export async function descargarPrivado(ruta) {
    validarRuta(ruta);

    const { data, error } = await supabase.storage
        .from(PRIVATE_BUCKET)
        .download(ruta);

    if (error) throw new Error(error.message);

    return {
        buffer: Buffer.from(await data.arrayBuffer()),
        tipo: data.type || 'application/octet-stream'
    };
}

// Eliminar archivo publico
export async function eliminarPublico(ruta) {
    validarRuta(ruta);

    const { error } = await supabase.storage
        .from(PUBLIC_BUCKET)
        .remove([ruta]);

    if (error) throw new Error(error.message);

    return true;
}

// Eliminar archivo privado
export async function eliminarPrivado(ruta) {
    validarRuta(ruta);

    const { error } = await supabase.storage
        .from(PRIVATE_BUCKET)
        .remove([ruta]);

    if (error) throw new Error(error.message);

    return true;
}
