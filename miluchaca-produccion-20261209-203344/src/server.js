import { rateLimit } from 'express-rate-limit';
import { subirPublico } from './storage.js';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { db } from './db.js';
import { asegurarEsquema } from './schema.js';
import registrarFunciones from './funciones.js';
import { adaptarFunciones } from './adaptador-funciones.js';
import 'dotenv/config';
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET no configurado o insuficientemente seguro');
}

const app=express();

const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    message: {
        error: 'Demasiados intentos. Intente nuevamente mas tarde.'
    }
});

const passwordLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    message: {
        error: 'Demasiados intentos de cambio de contrasena.'
    }
});
app.use(helmet({
    crossOriginResourcePolicy: {
        policy: 'cross-origin'
    },
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://cdn.jsdelivr.net"],
            imgSrc: [
                "'self'",
                "data:",
                "blob:",
                "https://ppgsvojggogwvznafxem.supabase.co"
            ],
            fontSrc: [
                "'self'",
                "data:",
                "https://fonts.gstatic.com", "https://cdn.jsdelivr.net"
            ],
            connectSrc: ["'self'"],
            frameSrc: ["'self'"],
            objectSrc: ["'none'"],
            upgradeInsecureRequests:
                process.env.NODE_ENV === 'production' ? [] : null
        }
    }
}));
app.use(cors({origin:process.env.FRONTEND_ORIGIN||'http://localhost:5173'}));
app.use(express.json({limit:'2mb'}));
const TABLES=JSON.parse('{"docentes": ["id", "nombre", "apellido", "dni", "correo", "telefono", "grado", "foto", "hoja_de_vida", "activo", "created_at", "nivel", "especialidad"], "configuracion": ["id", "nombre_colegio", "mision", "vision", "direccion", "telefono", "codigo_modular", "logo", "nivel_educativo", "correo_publico", "telefono_publico", "whatsapp", "horario_atencion", "facebook", "instagram", "youtube", "tiktok", "historia", "lema", "correo_admin", "created_at", "foto_directora", "nombre_directora", "mensaje_directora"], "noticias": ["id", "titulo", "resumen", "descripcion", "categoria", "fecha", "imagen", "imagenes", "activa", "created_at", "contenido"], "portadas": ["id", "clave", "etiqueta", "imagen_url", "actualizado_en"], "galeria": ["id", "titulo", "imagen", "imagenes", "categoria", "created_at", "descripcion", "fecha", "lugar", "activo"], "eventos": ["id", "titulo", "descripcion", "contenido", "imagen", "fecha", "hora", "lugar", "tipo", "publico", "activo", "created_at"]}');
const UPLOAD_DIR=path.resolve('uploads');fs.mkdirSync(UPLOAD_DIR,{recursive:true});
app.use('/uploads',(req,res)=>res.status(404).json({error:'Archivo no disponible'}));
const token=(req)=>req.headers.authorization?.replace(/^Bearer /,'');
function auth(req,res,next){try{req.user=jwt.verify(token(req),process.env.JWT_SECRET,{algorithms:['HS256']});next()}catch{res.status(401).json({error:'Acceso no autorizado'})}}
function checkTable(req,res,next){if(!Object.hasOwn(TABLES,req.params.table))return res.status(404).json({error:'Tabla no permitida'});next()}
const fields=(t)=>TABLES[t];
const safeCols=(t,obj)=>Object.entries(obj||{}).filter(([k])=>fields(t).includes(k)&&k!=='id');
app.get('/api/health',async(req,res)=>{try{await db.query('SELECT 1');res.json({ok:true})}catch{res.status(503).json({ok:false})}});
app.post('/api/auth/login', loginLimiter, async (req, res, next) => {
    try {
        const { email, password } = req.body || {};

        if (
            typeof email !== 'string' ||
            typeof password !== 'string' ||
            !email.trim() ||
            !password ||
            email.length > 254 ||
            Buffer.byteLength(password, 'utf8') > 72
        ) {
            return res.status(401).json({
                error: 'Credenciales invalidas'
            });
        }

        const [users] = await db.execute(
            'SELECT * FROM admin_users WHERE email=$1',
            [email.trim().toLowerCase()]
        );

        const u = users[0];

        if (!u || !await bcrypt.compare(password, u.password_hash)) {
            return res.status(401).json({
                error: 'Credenciales invalidas'
            });
        }

        res.json({
            token: jwt.sign(
                { id: u.id, email: u.email },
                process.env.JWT_SECRET,
                {
                    algorithm: 'HS256',
                    expiresIn: '8h'
                }
            ),
            user: {
                id: u.id,
                email: u.email
            }
        });

    } catch (error) {
        next(error);
    }
});

app.get('/api/auth/me',auth,(req,res)=>res.json({user:req.user}));
app.post('/api/auth/password', auth, passwordLimiter, async (req, res) => {
    try {
        const { currentPassword, password } = req.body || {};

        if (typeof currentPassword !== 'string' || !currentPassword) {
            return res.status(400).json({
                error: 'Ingrese la contrasena actual'
            });
        }

        if (
            typeof password !== 'string' ||
            password.length < 12 ||
            Buffer.byteLength(password, 'utf8') > 72
        ) {
            return res.status(400).json({
                error: 'La nueva contrasena debe tener al menos 12 caracteres y un maximo de 72 bytes'
            });
        }

        const [usuarios] = await db.query(
            'SELECT id, password_hash FROM admin_users WHERE id=$1',
            [req.user.id]
        );

        const usuario = usuarios[0];

        if (!usuario || !await bcrypt.compare(currentPassword, usuario.password_hash)) {
            return res.status(403).json({
                error: 'La contrasena actual es incorrecta'
            });
        }

        if (await bcrypt.compare(password, usuario.password_hash)) {
            return res.status(400).json({
                error: 'La nueva contrasena debe ser diferente de la actual'
            });
        }

        const hash = await bcrypt.hash(password, 12);

        const [resultado] = await db.query(
            'UPDATE admin_users SET password_hash=$1 WHERE id=$2 AND password_hash=$3',
            [hash, usuario.id, usuario.password_hash]
        );

        if (resultado.affectedRows !== 1) {
            return res.status(409).json({
                error: 'No se pudo completar el cambio. Intente nuevamente'
            });
        }

        res.json({ ok: true });

    } catch (error) {
        console.error('Error al cambiar contrasena:', error.message);

        res.status(500).json({
            error: 'No se pudo actualizar la contrasena'
        });
    }
});

const qid = k => '"' + k + '"';

const normalizar = (k, v) => {
    if (k === 'activo' || k === 'activa') {
        if (v === true || v === 'true') return 1;
        if (v === false || v === 'false') return 0;
    }

    if (k === 'imagenes' && Array.isArray(v)) {
        return JSON.stringify(v);
    }

    if (['fecha', 'fecha_fin', 'created_at',
         'actualizado_en'].includes(k) && v === '') {
        return null;
    }

    return v;
};

function errorCrud(mensaje) {
    const error = new Error(mensaje);
    error.status = 400;
    return error;
}

function condiciones(t, filtros, vals, permitidos = fields(t)) {
    if (!Array.isArray(filtros)) {
        throw errorCrud('Filtros invalidos');
    }

    return filtros.map(filtro => {
        if (!Array.isArray(filtro) || filtro.length !== 2) {
            throw errorCrud('Filtro invalido');
        }

        const [k, v] = filtro;

        if (!permitidos.includes(k)) {
            throw errorCrud('Filtro no permitido');
        }

        if (v === null) return qid(k) + ' IS NULL';

        vals.push(normalizar(k, v));
        return qid(k) + '=$' + vals.length;
    });
}

function manejarCrud(e, res, next) {
    if (e.status === 400) {
        return res.status(400).json({ error: e.message });
    }
    next(e);
}

// LECTURA
app.get('/api/data/:table', checkTable, async (req, res, next) => {
    try {
        const t = req.params.table;
        let administrador = false;

        try {
            jwt.verify(token(req), process.env.JWT_SECRET, { algorithms: ['HS256'] });
            administrador = true;
        } catch {}

        const privados = {
            docentes: ['dni', 'correo', 'telefono', 'hoja_de_vida'],
            configuracion: ['correo_admin']
        };

        const columnas = fields(t).filter(k =>
            administrador || !(privados[t] || []).includes(k)
        );

        const vals = [];
        let filtros;

        try {
            filtros = JSON.parse(req.query.filters || '[]');
        } catch {
            throw errorCrud('Filtros invalidos');
        }

        const where = condiciones(t, filtros, vals, columnas);

        if (!administrador) {
            if (columnas.includes('activo')) where.push('"activo"=1');
            if (columnas.includes('activa')) where.push('"activa"=1');
        }

        let sql = 'SELECT ' + columnas.map(qid).join(',') +
            ' FROM ' + qid(t);

        if (where.length) {
            sql += ' WHERE ' + where.join(' AND ');
        }

        if (req.query.order) {
            const [k, d] = String(req.query.order).split(':');

            if (!columnas.includes(k)) {
                throw errorCrud('Orden invalido');
            }

            sql += ' ORDER BY ' + qid(k) +
                (d === 'asc' ? ' ASC' : ' DESC');
        }

        const [rows] = await db.execute(sql, vals);
        res.json({ data: rows });

    } catch (e) {
        manejarCrud(e, res, next);
    }
});

// CREAR
app.post('/api/data/:table', checkTable, auth, async (req, res, next) => {
    try {
        const t = req.params.table;
        const lista = Array.isArray(req.body) ? req.body : [req.body];

        const grupos = lista.map(obj => safeCols(t, obj));

        if (!grupos.length || grupos.some(e => !e.length)) {
            throw errorCrud('Sin campos validos');
        }

        const resultado = [];

        for (const entries of grupos) {
            const keys = entries.map(([k]) => qid(k));
            const vals = entries.map(([k,v]) => normalizar(k,v));
            const qs = vals.map((_,i) => '$' + (i+1));

            const [r] = await db.execute(
                'INSERT INTO ' + qid(t) +
                ' (' + keys.join(',') + ')' +
                ' VALUES (' + qs.join(',') + ')' +
                ' RETURNING *',
                vals
            );

            resultado.push(...r.rows);
        }

        res.json({ data: resultado });

    } catch (e) {
        manejarCrud(e, res, next);
    }
});

// ACTUALIZAR
app.patch('/api/data/:table', checkTable, auth, async (req, res, next) => {
    try {
        const t = req.params.table;
        const { filters = [], values = {} } = req.body || {};
        const entries = safeCols(t, values);

        if (!entries.length || !filters.length) {
            throw errorCrud('Campos o filtros faltantes');
        }

        const vals = entries.map(([k,v]) => normalizar(k,v));

        const sets = entries.map(([k],i) =>
            qid(k) + '=$' + (i+1)
        );

        const where = condiciones(t, filters, vals);

        await db.execute(
            'UPDATE ' + qid(t) +
            ' SET ' + sets.join(',') +
            ' WHERE ' + where.join(' AND '),
            vals
        );

        res.json({ data: values });

    } catch (e) {
        manejarCrud(e, res, next);
    }
});

// INSERTAR O ACTUALIZAR
app.put('/api/data/:table/upsert', checkTable, auth, async (req, res, next) => {
    try {
        const t = req.params.table;

        const entries = Object.entries(req.body || {})
            .filter(([k]) => fields(t).includes(k));

        const conflicto = t === 'portadas' ? 'clave' : 'id';

        if (!entries.some(([k,v]) => k === conflicto && v != null && v !== '')) {
            throw errorCrud('Falta la clave de actualizacion');
        }

        const keys = entries.map(([k]) => qid(k));
        const vals = entries.map(([k,v]) => normalizar(k,v));
        const qs = vals.map((_,i) => '$' + (i+1));

        const updates = entries
            .filter(([k]) => k !== 'id' && k !== conflicto)
            .map(([k]) => qid(k) + '=EXCLUDED.' + qid(k));

        const accion = updates.length
            ? 'DO UPDATE SET ' + updates.join(',')
            : 'DO NOTHING';

        await db.execute(
            'INSERT INTO ' + qid(t) +
            ' (' + keys.join(',') + ')' +
            ' VALUES (' + qs.join(',') + ')' +
            ' ON CONFLICT (' + qid(conflicto) + ') ' +
            accion,
            vals
        );

        res.json({ data: req.body });

    } catch (e) {
        manejarCrud(e, res, next);
    }
});

// ELIMINAR
app.delete('/api/data/:table', checkTable, auth, async (req, res, next) => {
    try {
        const t = req.params.table;
        const filtros = req.body?.filters || [];

        if (!filtros.length) {
            throw errorCrud('Filtro obligatorio');
        }

        const vals = [];
        const where = condiciones(t, filtros, vals);

        await db.execute(
            'DELETE FROM ' + qid(t) +
            ' WHERE ' + where.join(' AND '),
            vals
        );

        res.json({ ok: true });

    } catch (e) {
        manejarCrud(e, res, next);
    }
});

const carpetasPublicas = new Map([
    ['noticias', 'noticias'],
    ['galeria', 'galeria'],
    ['portadas', 'portadas'],
    ['logos', 'institucional'],
    ['eventos', 'eventos'],
    ['docentes', 'docentes']
]);

const tiposImagen = {
    jpg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp'
};

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 8 * 1024 * 1024,
        files: 1
    }
});

function detectarImagen(buf) {
    if (
        buf.length > 12 &&
        buf[0] === 0xFF &&
        buf[1] === 0xD8 &&
        buf[2] === 0xFF
    ) return 'jpg';

    if (
        buf.length > 8 &&
        buf.subarray(0,8).equals(
            Buffer.from([0x89,0x50,0x4E,0x47,0x0D,0x0A,0x1A,0x0A])
        )
    ) return 'png';

    if (
        buf.length > 12 &&
        buf.subarray(0,4).toString('ascii') === 'RIFF' &&
        buf.subarray(8,12).toString('ascii') === 'WEBP'
    ) return 'webp';

    return null;
}

// Subida general de imagenes
app.post('/api/upload/:bucket', auth, upload.single('file'),
    async (req,res,next) => {
        try {
            const carpeta = carpetasPublicas.get(req.params.bucket);

            if (!carpeta) {
                return res.status(400).json({
                    error: 'Carpeta no permitida'
                });
            }

            if (!req.file) {
                return res.status(400).json({
                    error: 'No se recibio ninguna imagen'
                });
            }

            const ext = detectarImagen(req.file.buffer);

            if (!ext) {
                return res.status(400).json({
                    error: 'Use una imagen JPG, PNG o WebP valida'
                });
            }

            const ruta = carpeta + '/' + randomUUID() + '.' + ext;

            const resultado = await subirPublico(
                ruta,
                req.file.buffer,
                tiposImagen[ext]
            );

            res.json({
                url: resultado.url,
                ruta: resultado.ruta
            });

        } catch(error) {
            next(error);
        }
    }
);

// Fotografias de docentes
const uploadFoto = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 1
    }
});

app.post('/api/docentes/foto', auth, uploadFoto.single('foto'),
    async (req,res,next) => {
        try {
            if (!req.file) {
                return res.status(400).json({
                    error: 'No se recibio ninguna imagen'
                });
            }

            const ext = detectarImagen(req.file.buffer);

            if (!ext) {
                return res.status(400).json({
                    error: 'Use una imagen JPG, PNG o WebP valida'
                });
            }

            const ruta = 'docentes/' + randomUUID() + '.' + ext;

            const resultado = await subirPublico(
                ruta,
                req.file.buffer,
                tiposImagen[ext]
            );

            res.json({
                ruta: resultado.url,
                url: resultado.url
            });

        } catch(error) {
            next(error);
        }
    }
);

// ---------- Consulta de DNI (servicio externo autorizado, el token queda solo en el servidor) ----------
const dniCache=new Map(); // evita gastar cuota repitiendo el mismo DNI
const pick=(...v)=>v.find(x=>typeof x==='string'&&x.trim())?.trim()||'';
app.get('/api/dni/:dni',auth,async(req,res)=>{
  const dni=req.params.dni;
  if(!/^\d{8}$/.test(dni))return res.status(400).json({error:'El DNI debe tener exactamente 8 dígitos'});
  const token=process.env.DNI_API_TOKEN;
  if(!token)return res.status(503).json({error:'La consulta de DNI no está configurada en el servidor (falta DNI_API_TOKEN)'});
  const hit=dniCache.get(dni);if(hit&&Date.now()-hit.t<24*3600*1000)return res.json(hit.d);
  const base=process.env.DNI_API_URL||'https://api.decolecta.com/v1/reniec/dni';
  const ctrl=new AbortController();const timer=setTimeout(()=>ctrl.abort(),8000);
  try{
    const r=await fetch(base+'?numero='+dni,{headers:{Accept:'application/json',Authorization:'Bearer '+token},signal:ctrl.signal});
    if(r.status===404||r.status===422||r.status===400)return res.status(404).json({error:'No se encontraron datos para el DNI '+dni});
    if(r.status===401||r.status===403)return res.status(502).json({error:'El servicio de DNI rechazó las credenciales del servidor. Revise DNI_API_TOKEN'});
    if(r.status===429)return res.status(429).json({error:'Se alcanzó el límite de consultas de DNI. Intente más tarde'});
    if(!r.ok)return res.status(502).json({error:'El servicio de DNI no está disponible en este momento'});
    const j=await r.json().catch(()=>({}));const d=j.data&&typeof j.data==='object'?j.data:j;
    const nombres=pick(d.first_name,d.nombres,d.nombre);
    const paterno=pick(d.first_last_name,d.apellidoPaterno,d.apellido_paterno);
    const materno=pick(d.second_last_name,d.apellidoMaterno,d.apellido_materno);
    const apellido=[paterno,materno].filter(Boolean).join(' ');
    if(!nombres||!apellido)return res.status(404).json({error:'No se encontraron datos para el DNI '+dni});
    const out={dni,nombre:nombres,apellido};dniCache.set(dni,{t:Date.now(),d:out});res.json(out);
  }catch(e){
    res.status(504).json({error:e.name==='AbortError'?'El servicio de DNI tardó demasiado en responder':'No se pudo conectar con el servicio de DNI'});
  }finally{clearTimeout(timer)}
});

// ---------- Comunicados, calendario, documentos, consultas y estadísticas ----------
registrarFunciones(app,{auth,db:adaptarFunciones(db),multer,privateDir:path.resolve('private'),uploadDir:UPLOAD_DIR});
await asegurarEsquema(db);

// ---------- Integracion del frontend React ----------

const DIST_DIR = path.resolve('dist');

app.use('/api', (req, res) => {
    res.status(404).json({
        error: 'Ruta de API no encontrada'
    });
});

if (fs.existsSync(path.join(DIST_DIR, 'index.html'))) {

    app.use(express.static(DIST_DIR));

    app.get('*', (req, res) => {
        if (path.extname(req.path) || !req.accepts('html')) {
            return res.status(404).send('Recurso no encontrado');
        }

        res.sendFile(path.join(DIST_DIR, 'index.html'));
    });

    console.log('Frontend React integrado correctamente');
}

app.use((err, req, res, next) => {

    console.error('Error del servidor:', err.message);

    if (res.headersSent) {
        return next(err);
    }

    if (err instanceof multer.MulterError) {
        return res.status(400).json({
            error: err.code === 'LIMIT_FILE_SIZE'
                ? 'El archivo supera el tamano permitido'
                : 'No se pudo procesar el archivo'
        });
    }

    if (err.status === 400 || err.status === 413) {
        return res.status(err.status).json({
            error: 'Solicitud invalida o demasiado grande'
        });
    }

    res.status(500).json({
        error: 'Error interno del servidor'
    });
});

app.listen(Number(process.env.PORT||4000),()=>console.log('API Miluchaca en puerto '+(process.env.PORT||4000)));














