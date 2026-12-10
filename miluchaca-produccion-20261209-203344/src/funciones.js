import { subirPrivado, descargarPrivado, eliminarPrivado } from './storage.js';
import { subirPublico, eliminarPublico, obtenerUrlPublica } from './storage.js';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

class Valida extends Error {}
const h = (fn) => async (req, res, next) => {
  try { await fn(req, res); }
  catch (e) { if (e instanceof Valida) res.status(400).json({ error: e.message }); else next(e); }
};

// ---------- Validadores ----------
const txt = (v, nombre, { min = 0, max }) => {
  const t = String(v ?? '').trim();
  if (t.length < min) throw new Valida(min === 1 ? `${nombre} es obligatorio` : `${nombre} debe tener al menos ${min} caracteres`);
  if (t.length > max) throw new Valida(`${nombre} no puede superar ${max} caracteres`);
  return t;
};
const esFecha = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
const fecha = (v, nombre, { opcional = false } = {}) => {
  const s = String(v ?? '').trim();
  if (!s) { if (opcional) return null; throw new Valida(`${nombre} es obligatoria`); }
  if (!esFecha(s)) throw new Valida(`${nombre} no es una fecha válida`);
  return s;
};
const opcion = (v, lista, nombre) => {
  const s = String(v ?? '').trim();
  if (!lista.includes(s)) throw new Valida(`${nombre} no es válido`);
  return s;
};
const bool = (v) => (v === false || v === 0 || v === '0' || v === 'false' ? 0 : 1);
const hoyLima = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
const idParam = (req) => { const n = Number(req.params.id); if (!Number.isInteger(n) || n < 1) throw new Valida('Identificador no válido'); return n; };

export const TIPOS_COMUNICADO = ['Informativo', 'Importante', 'Urgente'];
export const TIPOS_EVENTO = ['Reunión', 'Celebración', 'Actividad', 'Feriado', 'Otro'];
export const CATEGORIAS_DOC = ['Reglamento', 'Formulario', 'Resolución', 'Comunicado', 'Otro'];
const ESTADOS_CONSULTA = ['nueva', 'en_proceso', 'respondida'];

const estadoComunicado = (c, hoy) =>
  !c.activo ? 'inactivo' : c.fecha_fin < hoy ? 'vencido' : c.fecha_inicio > hoy ? 'programado' : 'vigente';

export default function registrarFunciones(app, { auth, db, multer, privateDir, uploadDir }) {
  const DOCS_DIR = path.join(privateDir, 'documentos');
  fs.mkdirSync(DOCS_DIR, { recursive: true });

  // =====================================================================
  // 1. COMUNICADOS INSTITUCIONALES
  // =====================================================================
  // Imágenes de comunicados (JPG, PNG, WebP) en uploads/comunicados; en MySQL se guarda la ruta relativa
  const IMG_DIR = path.join(uploadDir, 'comunicados');
  fs.mkdirSync(IMG_DIR, { recursive: true });
  const IMG_MAX = 5 * 1024 * 1024;
  const subirImg = multer({ storage: multer.memoryStorage(), limits: { fileSize: IMG_MAX, files: 1 } }).single('imagen');
  const detectarImg = (buf) => {
    if (buf.length > 12 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
    if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
    if (buf.length > 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
    return null;
  };
  const PREFIJO_IMG = obtenerUrlPublica('comunicados/archivo.png')
    .replace(/archivo\.png$/, '');

  const nombreImagen = (ruta) => {
    if (typeof ruta !== 'string') return null;

    const prefijos = [
      '/uploads/comunicados/',
      PREFIJO_IMG
    ];

    for (const prefijo of prefijos) {
      if (!ruta.startsWith(prefijo)) continue;

      const nombre = ruta.slice(prefijo.length);

      if (/^[0-9a-f-]{36}\.(jpg|png|webp)$/.test(nombre)) {
        return nombre;
      }
    }

    return null;
  };

  const RUTA_IMG = {
    test: (ruta) => Boolean(nombreImagen(ruta))
  };

  const borrarImg = async (ruta) => {
    const nombre = nombreImagen(ruta);

    if (!nombre) return;

    const [referencias] = await db.query(
      'SELECT id FROM comunicados WHERE imagen=? OR imagen=?',
      [
        '/uploads/comunicados/' + nombre,
        obtenerUrlPublica('comunicados/' + nombre)
      ]
    );

    if (referencias.length) return;

    try {
      await eliminarPublico('comunicados/' + nombre);
    } catch (error) {
      console.error('Error eliminando imagen:', error.message);
    }
  };

  app.post('/api/admin/comunicados/imagen', auth, subirImg, h(async (req, res) => {

    if (!req.file) throw new Valida('Seleccione una imagen');

    const ext = detectarImg(req.file.buffer);

    if (!ext) {
      throw new Valida('Use una imagen JPG, PNG o WebP valida');
    }

    const tipos = {
      jpg: 'image/jpeg',
      png: 'image/png',
      webp: 'image/webp'
    };

    const nombre = randomUUID() + '.' + ext;

    const resultado = await subirPublico(
      'comunicados/' + nombre,
      req.file.buffer,
      tipos[ext]
    );

    res.json({
      ruta: resultado.url,
      url: resultado.url
    });
  }));

  const leerComunicado = (b) => {
    const imagen = String(b.imagen ?? '').trim();
    if (imagen && !RUTA_IMG.test(imagen)) throw new Valida('La imagen no es válida. Vuelva a subirla');
    const contenido = txt(b.contenido, 'El contenido', { max: 3000 });
    if (contenido && imagen) throw new Valida('Elija una sola opción: publique texto o una imagen, no ambos');
    if (!contenido && !imagen) throw new Valida('Escriba el texto del comunicado o suba una imagen');
    const fecha_inicio = fecha(b.fecha_inicio, 'La fecha de inicio');
    const fecha_fin = fecha(b.fecha_fin, 'La fecha de fin');
    if (fecha_fin < fecha_inicio) throw new Valida('La fecha de fin no puede ser anterior a la fecha de inicio');
    return {
      titulo: txt(b.titulo, 'El título', { min: 1, max: 150 }),
      contenido: contenido || null, imagen: imagen || null,
      tipo: opcion(b.tipo, TIPOS_COMUNICADO, 'El tipo'),
      fecha_inicio, fecha_fin, activo: bool(b.activo ?? true),
    };
  };

  app.get('/api/public/comunicados', h(async (req, res) => {
    const hoy = hoyLima();
    const [rows] = await db.query(
      `SELECT id,titulo,contenido,imagen,tipo,fecha_inicio,fecha_fin FROM comunicados
       WHERE activo=1 AND fecha_inicio<=? AND fecha_fin>=?
       ORDER BY CASE tipo WHEN 'Urgente' THEN 1 WHEN 'Importante' THEN 2 WHEN 'Informativo' THEN 3 ELSE 4 END, fecha_inicio DESC, id DESC`, [hoy, hoy]);
    res.json({ data: rows });
  }));
  app.get('/api/admin/comunicados', auth, h(async (req, res) => {
    const hoy = hoyLima();
    const [rows] = await db.query('SELECT * FROM comunicados ORDER BY fecha_inicio DESC, id DESC');
    res.json({ data: rows.map((c) => ({ ...c, estado: estadoComunicado(c, hoy) })) });
  }));
  app.post('/api/admin/comunicados', auth, h(async (req, res) => {
    const d = leerComunicado(req.body || {});
    const [r] = await db.query('INSERT INTO comunicados SET ?', [d]);
    res.status(201).json({ id: r.insertId });
  }));
  app.put('/api/admin/comunicados/:id', auth, h(async (req, res) => {
    const id = idParam(req); const d = leerComunicado(req.body || {});
    const [prev] = await db.query('SELECT imagen FROM comunicados WHERE id=?', [id]);
    if (!prev[0]) return res.status(404).json({ error: 'El comunicado no existe' });
    await db.query('UPDATE comunicados SET ? WHERE id=?', [d, id]);
    if (prev[0].imagen && prev[0].imagen !== d.imagen) await borrarImg(prev[0].imagen); // imagen reemplazada o quitada
    res.json({ ok: true });
  }));
  app.delete('/api/admin/comunicados/:id', auth, h(async (req, res) => {
    const id = idParam(req);
    const [prev] = await db.query('SELECT imagen FROM comunicados WHERE id=?', [id]);
    await db.query('DELETE FROM comunicados WHERE id=?', [id]);
    if (prev[0]) await borrarImg(prev[0].imagen);
    res.json({ ok: true });
  }));

  // =====================================================================
  // 2. CALENDARIO ESCOLAR (tabla eventos)
  // =====================================================================
  const leerEvento = (b) => {
    const f = fecha(b.fecha, 'La fecha');
    const ff = fecha(b.fecha_fin, 'La fecha de fin', { opcional: true });
    if (ff && ff < f) throw new Valida('La fecha de fin no puede ser anterior a la fecha de inicio');
    const hora = String(b.hora ?? '').trim();
    if (hora && !/^([01]\d|2[0-3]):[0-5]\d$/.test(hora)) throw new Valida('La hora no es válida');
    return {
      titulo: txt(b.titulo, 'El título', { min: 1, max: 150 }),
      descripcion: txt(b.descripcion, 'La descripción', { max: 2000 }) || null,
      fecha: f, fecha_fin: ff && ff !== f ? ff : null, hora: hora || null,
      lugar: txt(b.lugar, 'El lugar', { max: 150 }) || null,
      tipo: opcion(b.tipo, TIPOS_EVENTO, 'El tipo'),
      publico: txt(b.publico, 'El público', { max: 100 }) || null,
      activo: bool(b.activo ?? true),
    };
  };
  const COLS_EVENTO = 'id,titulo,descripcion,fecha,fecha_fin,hora,lugar,tipo,publico';

  app.get('/api/public/eventos', h(async (req, res) => {
    const mes = String(req.query.mes || '');
    if (mes) {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) throw new Valida('Mes no válido (use AAAA-MM)');
      const [y, m] = mes.split('-').map(Number);
      const ini = `${mes}-01`, fin = `${mes}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
      const [rows] = await db.query(
        `SELECT ${COLS_EVENTO} FROM eventos WHERE activo=1 AND fecha<=? AND COALESCE(fecha_fin,fecha)>=? ORDER BY fecha, hora`, [fin, ini]);
      return res.json({ data: rows });
    }
    const limite = Math.min(Math.max(parseInt(req.query.limite, 10) || 6, 1), 50);
    const [rows] = await db.query(
      `SELECT ${COLS_EVENTO} FROM eventos WHERE activo=1 AND COALESCE(fecha_fin,fecha)>=? ORDER BY fecha, hora LIMIT ?`, [hoyLima(), limite]);
    res.json({ data: rows });
  }));
  app.get('/api/admin/eventos', auth, h(async (req, res) => {
    const [rows] = await db.query('SELECT * FROM eventos ORDER BY fecha DESC, id DESC');
    res.json({ data: rows });
  }));
  app.post('/api/admin/eventos', auth, h(async (req, res) => {
    const d = leerEvento(req.body || {});
    const [r] = await db.query('INSERT INTO eventos SET ?, created_at=NOW(6)', [d]);
    res.status(201).json({ id: r.insertId });
  }));
  app.put('/api/admin/eventos/:id', auth, h(async (req, res) => {
    const id = idParam(req); const d = leerEvento(req.body || {});
    const [r] = await db.query('UPDATE eventos SET ? WHERE id=?', [d, id]);
    if (!r.affectedRows) return res.status(404).json({ error: 'El evento no existe' });
    res.json({ ok: true });
  }));
  app.delete('/api/admin/eventos/:id', auth, h(async (req, res) => {
    await db.query('DELETE FROM eventos WHERE id=?', [idParam(req)]);
    res.json({ ok: true });
  }));

  // =====================================================================
  // 3. DOCUMENTOS DESCARGABLES (archivos fuera de /uploads: solo salen por la ruta de descarga)
  // =====================================================================
  const DOC_MAX = 10 * 1024 * 1024;
  const subirDoc = multer({ storage: multer.memoryStorage(), limits: { fileSize: DOC_MAX, files: 1 } }).single('archivo');
  const nombreOriginal = (f) => Buffer.from(f.originalname, 'latin1').toString('utf8'); // multer entrega latin1
  const detectarDoc = (buf, ext) => {
    const pdf = buf.subarray(0, 5).toString('latin1') === '%PDF-';
    const zip = buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 3 && buf[3] === 4;
    const ole = buf.length > 4 && buf.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]));
    return (ext === 'pdf' && pdf) || ((ext === 'docx' || ext === 'xlsx') && zip) || ((ext === 'doc' || ext === 'xls') && ole);
  };
  const leerDoc = (b) => ({
    titulo: txt(b.titulo, 'El título', { min: 1, max: 150 }),
    descripcion: txt(b.descripcion, 'La descripción', { max: 500 }) || null,
    categoria: opcion(b.categoria, CATEGORIAS_DOC, 'La categoría'),
    resolucion: txt(b.resolucion, 'La resolución', { max: 100 }) || null,
    activo: bool(b.activo ?? true),
  });
  const tiposDocumento = {
    pdf: 'application/pdf',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  };

  const rutaDocumento = (archivo) => {
    if (!/^[0-9a-f-]{36}\.(pdf|doc|docx|xls|xlsx)$/i.test(archivo)) {
      throw new Error('Nombre de documento no valido');
    }

    return 'documentos/' + archivo;
  };

  const guardarArchivo = async (file) => {

    const ext = path.extname(nombreOriginal(file))
      .slice(1).toLowerCase();

    if (!tiposDocumento[ext] || !detectarDoc(file.buffer, ext)) {
      throw new Valida('Formato no permitido. Use PDF, Word o Excel');
    }

    const archivo = randomUUID() + '.' + ext;

    await subirPrivado(
      rutaDocumento(archivo),
      file.buffer,
      tiposDocumento[ext]
    );

    return {
      archivo,
      nombre_original: nombreOriginal(file).slice(0,255),
      extension: ext,
      tamano: file.size
    };
  };

  const borrarArchivo = async (archivo) => {

    if (!archivo) return;

    try {
      const [referencias] = await db.query(
        'SELECT id FROM documentos WHERE archivo=?',
        [archivo]
      );

      if (referencias.length) return;

      await eliminarPrivado(rutaDocumento(archivo));

    } catch(error) {
      console.error('Error eliminando documento:', error.message);
    }
  };

  app.get('/api/public/documentos', h(async (req,res) => {

    const [rows] = await db.query(
      'SELECT id,titulo,descripcion,categoria,resolucion,extension,tamano,created_at FROM documentos WHERE activo=1 ORDER BY created_at DESC, id DESC'
    );

    res.json({ data: rows });
  }));

  app.get('/api/public/documentos/:id/descargar', h(async (req,res) => {

    const id = idParam(req);

    const [rows] = await db.query(
      'SELECT * FROM documentos WHERE id=? AND activo=1',
      [id]
    );

    const d = rows[0];

    if (!d) {
      return res.status(404).json({
        error: 'El documento no esta disponible'
      });
    }

    const resultado = await descargarPrivado(
      rutaDocumento(d.archivo)
    );

    const [actualizado] = await db.query(
      'UPDATE documentos SET descargas=descargas+1 WHERE id=? AND activo=1 AND archivo=?',
      [id, d.archivo]
    );

    if (!actualizado.affectedRows) {
      return res.status(404).json({
        error: 'El documento no esta disponible'
      });
    }

    const base = d.titulo.normalize('NFD')
      .replace(/[\u0300-\u036f]/g,'')
      .replace(/[^\w\- ]+/g,'')
      .trim()
      .replace(/\s+/g,'_')
      .slice(0,80) || 'documento';

    res.attachment(base + '.' + d.extension);
    res.setHeader('Content-Type',
      tiposDocumento[d.extension] || 'application/octet-stream'
    );
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    res.send(resultado.buffer);
  }));

  app.get('/api/admin/documentos', auth, h(async (req, res) => {
    const [rows] = await db.query('SELECT * FROM documentos ORDER BY created_at DESC, id DESC');
    res.json({ data: rows });
  }));
  app.post('/api/admin/documentos', auth, subirDoc, h(async (req, res) => {
    if (!req.file) throw new Valida('Seleccione el archivo del documento');
    const d = leerDoc(req.body || {});
    const f = await guardarArchivo(req.file);
    try { const [r] = await db.query('INSERT INTO documentos SET ?', [{ ...d, ...f }]); res.status(201).json({ id: r.insertId }); }
    catch (e) { await borrarArchivo(f.archivo); throw e; }
  }));
  app.put('/api/admin/documentos/:id', auth, subirDoc, h(async (req, res) => {
    const id = idParam(req); const d = leerDoc(req.body || {});
    const [rows] = await db.query('SELECT archivo FROM documentos WHERE id=?', [id]);
    if (!rows[0]) return res.status(404).json({ error: 'El documento no existe' });
    const f = req.file ? await guardarArchivo(req.file) : {};
    try {
      const [r] = await db.query(
        'UPDATE documentos SET ? WHERE id=?',
        [{ ...d, ...f }, id]
      );

      if (!r.affectedRows) {
        throw new Error('El documento no existe');
      }

    } catch(error) {
      if (req.file) await borrarArchivo(f.archivo);
      throw error;
    }
    if (req.file) await borrarArchivo(rows[0].archivo);
    res.json({ ok: true });
  }));
  app.delete('/api/admin/documentos/:id', auth, h(async (req, res) => {
    const id = idParam(req);
    const [rows] = await db.query('SELECT archivo FROM documentos WHERE id=?', [id]);
    await db.query('DELETE FROM documentos WHERE id=?', [id]);
    if (rows[0]) await borrarArchivo(rows[0].archivo);
    res.json({ ok: true });
  }));

  // =====================================================================
  // 4. CONSULTAS INSTITUCIONALES
  // =====================================================================
  const intentos = new Map();
  const permitido = (ip) => {
    const ahora = Date.now();
    const l = (intentos.get(ip) || []).filter((t) => ahora - t < 3600e3);
    if (l.length >= 5) { intentos.set(ip, l); return false; }
    l.push(ahora); intentos.set(ip, l); return true;
  };
  setInterval(() => { const ahora = Date.now(); for (const [ip, l] of intentos) if (l.every((t) => ahora - t >= 3600e3)) intentos.delete(ip); }, 600e3).unref();

  app.post('/api/public/consultas', h(async (req, res) => {
    const b = req.body || {};
    if (String(b.sitio || '').trim()) return res.status(201).json({ ok: true }); // campo trampa para bots: se ignora en silencio
    const correo = txt(b.correo, 'El correo', { min: 1, max: 150 });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(correo)) throw new Valida('Ingrese un correo electrónico válido');
    const telefono = String(b.telefono ?? '').replace(/\D/g, '');
    if (telefono && telefono.length !== 9) throw new Valida('El celular debe tener 9 dígitos');
    const d = {
      nombre: txt(b.nombre, 'El nombre', { min: 2, max: 100 }), correo, telefono: telefono || null,
      asunto: txt(b.asunto, 'El asunto', { min: 3, max: 150 }),
      mensaje: txt(b.mensaje, 'El mensaje', { min: 10, max: 2000 }),
    };
    if (!permitido(req.ip)) return res.status(429).json({ error: 'Envió demasiadas consultas. Intente nuevamente en una hora' });
    await db.query('INSERT INTO consultas SET ?', [d]);
    res.status(201).json({ ok: true });
  }));
  app.get('/api/admin/consultas', auth, h(async (req, res) => {
    const [rows] = await db.query('SELECT * FROM consultas ORDER BY created_at DESC, id DESC');
    res.json({ data: rows });
  }));
  app.patch('/api/admin/consultas/:id', auth, h(async (req, res) => {
    const id = idParam(req); const b = req.body || {};
    const estado = opcion(b.estado, ESTADOS_CONSULTA, 'El estado');
    const respuesta = txt(b.respuesta, 'La respuesta', { max: 2000 }) || null;
    const [r] = await db.query(
      'UPDATE consultas SET estado=?, respuesta=?, atendido_en=CASE WHEN ?=\'respondida\' THEN COALESCE(atendido_en, NOW()) ELSE NULL END WHERE id=?',
      [estado, respuesta, estado, id]);
    if (!r.affectedRows) return res.status(404).json({ error: 'La consulta no existe' });
    res.json({ ok: true });
  }));
  app.delete('/api/admin/consultas/:id', auth, h(async (req, res) => {
    await db.query('DELETE FROM consultas WHERE id=?', [idParam(req)]);
    res.json({ ok: true });
  }));

  // =====================================================================
  // 5. ESTADÍSTICAS DEL DASHBOARD
  // =====================================================================
  app.get('/api/admin/stats', auth, h(async (req, res) => {
    const hoy = hoyLima();
    const [y, m] = hoy.split('-').map(Number);
    const meses = Array.from({ length: 6 }, (_, i) => { const d = new Date(Date.UTC(y, m - 1 - (5 - i), 1)); return d.toISOString().slice(0, 7); });
    const desde = meses[0] + '-01';
    const uno = async (sql, p = []) => (await db.query(sql, p))[0][0];
    const porMes = async (tabla, col) => {
      const [rows] = await db.query(`SELECT TO_CHAR(${col},'YYYY-MM') mes, COUNT(*) n FROM ${tabla} WHERE ${col}>=? GROUP BY mes`, [desde]);
      return Object.fromEntries(rows.map((r) => [r.mes, Number(r.n)]));
    };
    const [doc, not, eve, com, dcs, gal, con, pN, pC, pD, pE, cM, top, rec] = await Promise.all([
      uno('SELECT COALESCE(SUM(CASE WHEN activo=1 THEN 1 ELSE 0 END),0) activos, COALESCE(SUM(CASE WHEN activo=0 THEN 1 ELSE 0 END),0) inactivos FROM docentes'),
      uno('SELECT COUNT(*) total, COALESCE(SUM(CASE WHEN activa=1 THEN 1 ELSE 0 END),0) activas FROM noticias'),
      uno('SELECT COUNT(*) total, COALESCE(SUM(CASE WHEN activo=1 AND COALESCE(fecha_fin,fecha)>=? THEN 1 ELSE 0 END),0) proximos FROM eventos', [hoy]),
      uno('SELECT COUNT(*) total, COALESCE(SUM(CASE WHEN activo=1 AND fecha_inicio<=? AND fecha_fin>=? THEN 1 ELSE 0 END),0) vigentes FROM comunicados', [hoy, hoy]),
      uno('SELECT COUNT(*) total, COALESCE(SUM(CASE WHEN activo=1 THEN 1 ELSE 0 END),0) activos, COALESCE(SUM(descargas),0) descargas FROM documentos'),
      uno('SELECT COUNT(*) total FROM galeria'),
      uno("SELECT COUNT(*) total, COALESCE(SUM(CASE WHEN estado='nueva' THEN 1 ELSE 0 END),0) nuevas, COALESCE(SUM(CASE WHEN estado='en_proceso' THEN 1 ELSE 0 END),0) en_proceso, COALESCE(SUM(CASE WHEN estado='respondida' THEN 1 ELSE 0 END),0) respondidas FROM consultas"),
      porMes('noticias', 'COALESCE(created_at, fecha)'), porMes('comunicados', 'created_at'), porMes('documentos', 'created_at'), porMes('eventos', 'COALESCE(created_at, fecha)'),
      porMes('consultas', 'created_at'),
      db.query('SELECT id,titulo,categoria,descargas FROM documentos ORDER BY descargas DESC, id DESC LIMIT 5').then((r) => r[0]),
      db.query(`(SELECT 'Noticia' tipo, titulo, COALESCE(created_at, fecha) f FROM noticias)
        UNION ALL (SELECT 'Comunicado', titulo, created_at FROM comunicados)
        UNION ALL (SELECT 'Documento', titulo, created_at FROM documentos)
        UNION ALL (SELECT 'Evento', titulo, COALESCE(created_at, fecha) FROM eventos)
        UNION ALL (SELECT 'Consulta', asunto, created_at FROM consultas)
        ORDER BY f DESC LIMIT 6`).then((r) => r[0]),
    ]);
    const n = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Number(v)]));
    res.json({
      docentes: n(doc), noticias: n(not), eventos: n(eve), comunicados: n(com), documentos: n(dcs), galeria: n(gal), consultas: n(con),
      publicacionesPorMes: meses.map((mes) => ({ mes, noticias: pN[mes] || 0, comunicados: pC[mes] || 0, documentos: pD[mes] || 0, eventos: pE[mes] || 0 })),
      consultasPorMes: meses.map((mes) => ({ mes, total: cM[mes] || 0 })),
      topDocumentos: top.map((t) => ({ ...t, descargas: Number(t.descargas) })),
      recientes: rec,
    });
  }));
}



