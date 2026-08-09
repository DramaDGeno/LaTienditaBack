const express = require("express");
const cors = require("cors");
const multer = require("multer");
const mysql = require("mysql2/promise");

const app = express();
const PUERTO = 4000;

// ── Conexión a MySQL ───────────────────────────────────────────────
const dbConfig = {
  host: "localhost",
  user: "root",
  password: "root",
  database: "tiendita",
  port: 3306,
};

const pool = mysql.createPool(dbConfig);

// ── Multer en memoria ──────────────────────────────────────────────
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith("image/")) cb(null, true);
    else cb(new Error("Solo se permiten archivos de imagen"));
  },
});

// ── Middlewares ────────────────────────────────────────────────────
app.use(cors());
app.use(express.json());

// ── Helpers ────────────────────────────────────────────────────────
function bufferADataUri(buffer, tipo) {
  return buffer && tipo ? `data:${tipo};base64,${buffer.toString("base64")}` : null;
}

function conImagenLegible(fila) {
  const { imagen, imagen_tipo, ...resto } = fila;
  return { ...resto, imagen: bufferADataUri(imagen, imagen_tipo) };
}

function conFotoLegible(fila) {
  const { foto, foto_tipo, ...resto } = fila;
  return { ...resto, foto: bufferADataUri(foto, foto_tipo) };
}

// ── Ruta de prueba ─────────────────────────────────────────────────
app.get("/", (req, res) => {
  res.json({ mensaje: "API de Tiendita funcionando" });
});

// ═══════════════════════════════════════════════════════════════════
// PRODUCTOS
// ═══════════════════════════════════════════════════════════════════

// El catalogo solo debe mostrar productos con status = 'Activo'.
// Un producto puede quedar 'Inactivo' por un soft delete (ver DELETE
// mas abajo), asi que este filtro es lo que los oculta del front.
app.get("/api/productos", async (req, res) => {
  try {
    const [filas] = await pool.query(
      "SELECT * FROM productos WHERE status = 'Activo' ORDER BY creado_en DESC"
    );
    res.json(filas.map(conImagenLegible));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "No se pudieron obtener los productos" });
  }
});

app.get("/api/productos/:id", async (req, res) => {
  try {
    const [filas] = await pool.query("SELECT * FROM productos WHERE id = ?", [req.params.id]);
    if (filas.length === 0) return res.status(404).json({ error: "Producto no encontrado" });
    res.json(conImagenLegible(filas[0]));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "No se pudo obtener el producto" });
  }
});

app.post("/api/productos", upload.single("imagen"), async (req, res) => {
  const { nombre, precio, precio_neto, descripcion, disponible } = req.body;

  if (!nombre || !precio || !descripcion) {
    return res.status(400).json({ error: "Faltan campos requeridos" });
  }

  const estaDisponible = disponible === "1" || disponible === "true";
  const imagenBuffer = req.file ? req.file.buffer : null;
  const imagenTipo = req.file ? req.file.mimetype : null;
  const precioNetoValor = precio_neto ? Number(precio_neto) : null;

  try {
    const [resultado] = await pool.query(
      `INSERT INTO productos (nombre, precio, precio_neto, descripcion, disponible, imagen, imagen_tipo)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [nombre, precio, precioNetoValor, descripcion, estaDisponible ? 1 : 0, imagenBuffer, imagenTipo]
    );
    const [nuevoProducto] = await pool.query("SELECT * FROM productos WHERE id = ?", [resultado.insertId]);
    res.status(201).json(conImagenLegible(nuevoProducto[0]));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "No se pudo crear el producto" });
  }
});

app.put("/api/productos/:id", upload.single("imagen"), async (req, res) => {
  const { nombre, precio, precio_neto, descripcion, disponible } = req.body;
  const estaDisponible = disponible === "1" || disponible === "true";
  const precioNetoValor = precio_neto ? Number(precio_neto) : null;

  try {
    let imagenBuffer, imagenTipo;
    if (req.file) {
      imagenBuffer = req.file.buffer;
      imagenTipo = req.file.mimetype;
    } else {
      const [actual] = await pool.query("SELECT imagen, imagen_tipo FROM productos WHERE id = ?", [req.params.id]);
      imagenBuffer = actual[0]?.imagen || null;
      imagenTipo = actual[0]?.imagen_tipo || null;
    }

    await pool.query(
      `UPDATE productos SET nombre = ?, precio = ?, precio_neto = ?, descripcion = ?, disponible = ?, imagen = ?, imagen_tipo = ? WHERE id = ?`,
      [nombre, precio, precioNetoValor, descripcion, estaDisponible ? 1 : 0, imagenBuffer, imagenTipo, req.params.id]
    );
    const [actualizado] = await pool.query("SELECT * FROM productos WHERE id = ?", [req.params.id]);
    if (actualizado.length === 0) return res.status(404).json({ error: "Producto no encontrado" });
    res.json(conImagenLegible(actualizado[0]));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "No se pudo actualizar el producto" });
  }
});

// ── DELETE /api/productos/:id ───────────────────────────────────────
// Regla de negocio: si el producto YA aparece en algun detalle_pedido
// (fue vendido/cotizado alguna vez), no se puede borrar de verdad sin
// romper el historial de pedidos -> se hace un soft delete (status =
// 'Inactivo'). Si nunca se uso en ningun pedido, se hace un hard
// delete real. El frontend no distingue el caso: en ambos recibe un
// 204 y listo, por lo que no hace falta decidir nada del lado del cliente.
app.delete("/api/productos/:id", async (req, res) => {
  try {
    const [uso] = await pool.query(
      "SELECT COUNT(*) AS total FROM detalles_pedido WHERE id_producto = ?",
      [req.params.id]
    );

    if (uso[0].total > 0) {
      const [resultado] = await pool.query(
        "UPDATE productos SET status = 'Inactivo' WHERE id = ?",
        [req.params.id]
      );
      if (resultado.affectedRows === 0) {
        return res.status(404).json({ error: "Producto no encontrado" });
      }
      return res.status(204).send();
    }

    const [resultado] = await pool.query("DELETE FROM productos WHERE id = ?", [req.params.id]);
    if (resultado.affectedRows === 0) {
      return res.status(404).json({ error: "Producto no encontrado" });
    }
    res.status(204).send();
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "No se pudo eliminar el producto" });
  }
});

// ═══════════════════════════════════════════════════════════════════
// CLIENTES
// ═══════════════════════════════════════════════════════════════════

app.get("/api/clientes", async (req, res) => {
  try {
    const [filas] = await pool.query("SELECT * FROM clientes ORDER BY creado_en DESC");
    res.json(filas.map(conFotoLegible));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "No se pudieron obtener los clientes" });
  }
});

app.get("/api/clientes/:id", async (req, res) => {
  try {
    const [filas] = await pool.query("SELECT * FROM clientes WHERE id = ?", [req.params.id]);
    if (filas.length === 0) return res.status(404).json({ error: "Cliente no encontrado" });
    res.json(conFotoLegible(filas[0]));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "No se pudo obtener el cliente" });
  }
});

app.post("/api/clientes", upload.single("foto"), async (req, res) => {
  const { nombre_completo, enlace, numero } = req.body;
  if (!nombre_completo || !enlace) return res.status(400).json({ error: "Faltan campos requeridos" });
  const fotoBuffer = req.file ? req.file.buffer : null;
  const fotoTipo = req.file ? req.file.mimetype : null;
  const numeroLimpio = numero && numero.trim() ? numero.trim() : null;

  try {
    const [resultado] = await pool.query(
      `INSERT INTO clientes (nombre_completo, enlace, numero, foto, foto_tipo) VALUES (?, ?, ?, ?, ?)`,
      [nombre_completo, enlace, numeroLimpio, fotoBuffer, fotoTipo]
    );
    const [nuevoCliente] = await pool.query("SELECT * FROM clientes WHERE id = ?", [resultado.insertId]);
    res.status(201).json(conFotoLegible(nuevoCliente[0]));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "No se pudo crear el cliente" });
  }
});

app.put("/api/clientes/:id", upload.single("foto"), async (req, res) => {
  const { nombre_completo, enlace, numero } = req.body;
  const numeroLimpio = numero && numero.trim() ? numero.trim() : null;
  try {
    let fotoBuffer, fotoTipo;
    if (req.file) {
      fotoBuffer = req.file.buffer;
      fotoTipo = req.file.mimetype;
    } else {
      const [actual] = await pool.query("SELECT foto, foto_tipo FROM clientes WHERE id = ?", [req.params.id]);
      fotoBuffer = actual[0]?.foto || null;
      fotoTipo = actual[0]?.foto_tipo || null;
    }
    await pool.query(
      `UPDATE clientes SET nombre_completo = ?, enlace = ?, numero = ?, foto = ?, foto_tipo = ? WHERE id = ?`,
      [nombre_completo, enlace, numeroLimpio, fotoBuffer, fotoTipo, req.params.id]
    );
    const [actualizado] = await pool.query("SELECT * FROM clientes WHERE id = ?", [req.params.id]);
    if (actualizado.length === 0) return res.status(404).json({ error: "Cliente no encontrado" });
    res.json(conFotoLegible(actualizado[0]));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "No se pudo actualizar el cliente" });
  }
});

app.delete("/api/clientes/:id", async (req, res) => {
  try {
    const [resultado] = await pool.query("DELETE FROM clientes WHERE id = ?", [req.params.id]);
    if (resultado.affectedRows === 0) return res.status(404).json({ error: "Cliente no encontrado" });
    res.status(204).send();
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "No se pudo eliminar el cliente" });
  }
});

// ═══════════════════════════════════════════════════════════════════
// PEDIDOS
// ═══════════════════════════════════════════════════════════════════

function generarReferencia(clienteNombre, fechaCompromiso) {
  const fechaActual = new Date();
  const fechaStr = fechaActual.toISOString().slice(0, 10).replace(/-/g, '');
  const nombreCorto = clienteNombre.replace(/\s/g, '').substring(0, 4).toUpperCase();
  const fechaComp = fechaCompromiso.replace(/-/g, '');
  const letrasAleatorias = Math.random().toString(36).substring(2, 5).toUpperCase();
  return `${fechaStr}_${nombreCorto}_${fechaComp}_${letrasAleatorias}`;
}

app.get("/api/pedidos", async (req, res) => {
  try {
    const {
      page = 1, limit = 12, search = "",
      status_entrega = "", status_cobro = "",
      sortBy = "fecha_compromiso", sortOrder = "ASC"
    } = req.query;

    const offset = (parseInt(page) - 1) * parseInt(limit);
    const params = [];
    let where = [];

    if (search) {
      where.push("c.nombre_completo LIKE ?");
      params.push(`%${search}%`);
    }
    if (status_entrega) {
      where.push("p.status_entrega = ?");
      params.push(status_entrega);
    }
    if (status_cobro) {
      where.push("p.status_cobro = ?");
      params.push(status_cobro);
    }

    const whereClause = where.length > 0 ? "WHERE " + where.join(" AND ") : "";
    const columnasPermitidas = ["fecha_pedido", "fecha_compromiso", "total"];
    const ordenValido = columnasPermitidas.includes(sortBy) ? sortBy : "fecha_compromiso";
    const direccion = sortOrder.toUpperCase() === "DESC" ? "DESC" : "ASC";

    const [countResult] = await pool.query(
      `SELECT COUNT(*) as total FROM pedidos p INNER JOIN clientes c ON p.id_cliente = c.id ${whereClause}`,
      params
    );
    const total = countResult[0].total;
    const totalPaginas = Math.ceil(total / parseInt(limit));

    const [pedidos] = await pool.query(
      `SELECT p.*,
              c.id as cliente_id,
              c.nombre_completo as cliente_nombre,
              c.foto as cliente_foto,
              c.foto_tipo as cliente_foto_tipo
       FROM pedidos p
       INNER JOIN clientes c ON p.id_cliente = c.id
       ${whereClause}
       ORDER BY p.${ordenValido} ${direccion}
       LIMIT ? OFFSET ?`,
      [...params, parseInt(limit), offset]
    );

    const pedidosFormateados = pedidos.map(pedido => ({
      id_pedido: pedido.id_pedido,
      referencia: pedido.referencia,
      fecha_pedido: pedido.fecha_pedido,
      fecha_compromiso: pedido.fecha_compromiso,
      status_entrega: pedido.status_entrega,
      status_cobro: pedido.status_cobro,
      monto_pagado: pedido.monto_pagado,
      costo_envio: pedido.costo_envio,
      total: pedido.total,
      cliente: {
        id: pedido.cliente_id,
        nombre_completo: pedido.cliente_nombre,
        foto: bufferADataUri(pedido.cliente_foto, pedido.cliente_foto_tipo)
      }
    }));

    res.json({
      pedidos: pedidosFormateados,
      total,
      totalPaginas,
      pagina: parseInt(page),
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "No se pudieron obtener los pedidos" });
  }
});

app.get("/api/pedidos/:id", async (req, res) => {
  try {
    const [pedidos] = await pool.query(
      `SELECT p.*,
              c.id as cliente_id, c.nombre_completo as cliente_nombre,
              c.foto as cliente_foto, c.foto_tipo as cliente_foto_tipo
       FROM pedidos p
       INNER JOIN clientes c ON p.id_cliente = c.id
       WHERE p.id_pedido = ?`,
      [req.params.id]
    );
    if (pedidos.length === 0) return res.status(404).json({ error: "Pedido no encontrado" });

    const pedido = pedidos[0];

    const [detalles] = await pool.query(
      `SELECT d.*, pr.nombre as producto_nombre, pr.imagen, pr.imagen_tipo
       FROM detalles_pedido d
       INNER JOIN productos pr ON d.id_producto = pr.id
       WHERE d.id_pedido = ?
       ORDER BY d.id_detalle`,
      [pedido.id_pedido]
    );

    const detallesFormateados = detalles.map(d => ({
      id_detalle: d.id_detalle,
      id_producto: d.id_producto,
      cantidad: d.cantidad,
      precio_unitario: d.precio_unitario,
      precio_neto_unitario: d.precio_neto_unitario,
      subtotal: d.subtotal,
      comentario: d.comentario,
      producto: {
        id: d.id_producto,
        nombre: d.producto_nombre,
        imagen: bufferADataUri(d.imagen, d.imagen_tipo)
      }
    }));

    res.json({
      id_pedido: pedido.id_pedido,
      referencia: pedido.referencia,
      id_cliente: pedido.id_cliente,
      fecha_pedido: pedido.fecha_pedido,
      fecha_compromiso: pedido.fecha_compromiso,
      status_entrega: pedido.status_entrega,
      status_cobro: pedido.status_cobro,
      monto_pagado: pedido.monto_pagado,
      costo_envio: pedido.costo_envio,
      total: pedido.total,
      cliente: {
        id: pedido.cliente_id,
        nombre_completo: pedido.cliente_nombre,
        foto: bufferADataUri(pedido.cliente_foto, pedido.cliente_foto_tipo)
      },
      detalles: detallesFormateados
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "No se pudo obtener el pedido" });
  }
});

app.post("/api/pedidos", async (req, res) => {
  const {
    id_cliente, fecha_compromiso,
    status_entrega = "Elaborando", status_cobro,
    monto_pagado = 0, costo_envio = 0, detalles
  } = req.body;

  if (!id_cliente || !fecha_compromiso || !status_cobro || !detalles || detalles.length === 0) {
    return res.status(400).json({ error: "Faltan campos requeridos o detalles vacíos" });
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [clienteRows] = await connection.query("SELECT nombre_completo FROM clientes WHERE id = ?", [id_cliente]);
    if (clienteRows.length === 0) throw new Error("Cliente no existe");
    const referencia = generarReferencia(clienteRows[0].nombre_completo, fecha_compromiso);

    const [resultPedido] = await connection.query(
      `INSERT INTO pedidos (referencia, id_cliente, fecha_compromiso, status_entrega, status_cobro, monto_pagado, costo_envio, total)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
      [referencia, id_cliente, fecha_compromiso, status_entrega, status_cobro, monto_pagado, costo_envio]
    );
    const idPedido = resultPedido.insertId;

    let total = 0;
    for (const detalle of detalles) {
      const { id_producto, cantidad, comentario } = detalle;
      const [prodRows] = await connection.query(
        "SELECT precio, precio_neto FROM productos WHERE id = ?", [id_producto]
      );
      if (prodRows.length === 0) throw new Error(`Producto con ID ${id_producto} no existe`);

      const precio_unitario = prodRows[0].precio;
      const precio_neto_unitario = prodRows[0].precio_neto ?? null;
      const subtotal = precio_unitario * cantidad;
      total += subtotal;

      await connection.query(
        `INSERT INTO detalles_pedido (id_pedido, id_producto, cantidad, precio_unitario, precio_neto_unitario, subtotal, comentario)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [idPedido, id_producto, cantidad, precio_unitario, precio_neto_unitario, subtotal, comentario || null]
      );
    }

    total += parseFloat(costo_envio);
    await connection.query("UPDATE pedidos SET total = ? WHERE id_pedido = ?", [total, idPedido]);

    await connection.commit();
    res.status(201).json({ id_pedido: idPedido, referencia, total });
  } catch (error) {
    await connection.rollback();
    console.error(error);
    res.status(500).json({ error: error.message || "No se pudo crear el pedido" });
  } finally {
    connection.release();
  }
});

app.put("/api/pedidos/:id", async (req, res) => {
  const {
    status_entrega, status_cobro, monto_pagado,
    costo_envio, fecha_compromiso, detalles
  } = req.body;
  const idPedido = req.params.id;

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [pedidoExistente] = await connection.query("SELECT * FROM pedidos WHERE id_pedido = ?", [idPedido]);
    if (pedidoExistente.length === 0) {
      await connection.rollback();
      return res.status(404).json({ error: "Pedido no encontrado" });
    }

    await connection.query(
      `UPDATE pedidos SET status_entrega = ?, status_cobro = ?, monto_pagado = ?, costo_envio = ?, fecha_compromiso = ?
       WHERE id_pedido = ?`,
      [status_entrega, status_cobro, monto_pagado, costo_envio, fecha_compromiso, idPedido]
    );

    await connection.query("DELETE FROM detalles_pedido WHERE id_pedido = ?", [idPedido]);

    let total = 0;
    for (const detalle of detalles) {
      const { id_producto, cantidad, comentario } = detalle;
      const [prodRows] = await connection.query(
        "SELECT precio, precio_neto FROM productos WHERE id = ?", [id_producto]
      );
      if (prodRows.length === 0) throw new Error(`Producto con ID ${id_producto} no existe`);

      const precio_unitario = prodRows[0].precio;
      const precio_neto_unitario = prodRows[0].precio_neto ?? null;
      const subtotal = precio_unitario * cantidad;
      total += subtotal;

      await connection.query(
        `INSERT INTO detalles_pedido (id_pedido, id_producto, cantidad, precio_unitario, precio_neto_unitario, subtotal, comentario)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [idPedido, id_producto, cantidad, precio_unitario, precio_neto_unitario, subtotal, comentario || null]
      );
    }

    total += parseFloat(costo_envio) || 0;
    await connection.query("UPDATE pedidos SET total = ? WHERE id_pedido = ?", [total, idPedido]);

    await connection.commit();
    res.json({ mensaje: "Pedido actualizado", total });
  } catch (error) {
    await connection.rollback();
    console.error(error);
    res.status(500).json({ error: error.message || "No se pudo actualizar el pedido" });
  } finally {
    connection.release();
  }
});

app.delete("/api/pedidos/:id", async (req, res) => {
  try {
    const [result] = await pool.query("DELETE FROM pedidos WHERE id_pedido = ?", [req.params.id]);
    if (result.affectedRows === 0) return res.status(404).json({ error: "Pedido no encontrado" });
    res.status(204).send();
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "No se pudo eliminar el pedido" });
  }
});

// ═══════════════════════════════════════════════════════════════════
// DASHBOARD
// ═══════════════════════════════════════════════════════════════════

app.get("/api/dashboard", async (req, res) => {
  try {
    const { month } = req.query; // formato YYYY-MM
    if (!month || !/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ error: "Mes inválido (YYYY-MM)" });
    }
    const [year, mes] = month.split("-");

    // 1. Ganancias totales (suma de total de pedidos del mes)
    const [gananciaTotal] = await pool.query(
      `SELECT COALESCE(SUM(total), 0) AS total FROM pedidos 
       WHERE YEAR(fecha_pedido) = ? AND MONTH(fecha_pedido) = ?`,
      [year, mes]
    );
    const totalGanancias = gananciaTotal[0].total;

    // 2. Ganancia real (suma del margen: (precio_unitario - precio_neto_unitario) * cantidad)
  const [gananciaReal] = await pool.query(
  `SELECT COALESCE(SUM((d.precio_unitario - COALESCE(d.precio_neto_unitario, 0)) * d.cantidad), 0) AS \`real\`
   FROM detalles_pedido d
   JOIN pedidos p ON d.id_pedido = p.id_pedido
   WHERE YEAR(p.fecha_pedido) = ? AND MONTH(p.fecha_pedido) = ?`,
  [year, mes]
);
    const totalGananciaReal = gananciaReal[0].real;

    // 3. Datos para gráfica de pastel: productos más comprados (por cantidad)
    const [productosCantidad] = await pool.query(
      `SELECT pr.nombre, SUM(d.cantidad) AS total_cantidad
       FROM detalles_pedido d
       JOIN productos pr ON d.id_producto = pr.id
       JOIN pedidos p ON d.id_pedido = p.id_pedido
       WHERE YEAR(p.fecha_pedido) = ? AND MONTH(p.fecha_pedido) = ?
       GROUP BY pr.id, pr.nombre
       ORDER BY total_cantidad DESC`,
      [year, mes]
    );

    // 4. Top 10 productos que más ganancias (reales) generan
    const [topProductosGanancias] = await pool.query(
      `SELECT pr.nombre,
              SUM((d.precio_unitario - COALESCE(d.precio_neto_unitario, 0)) * d.cantidad) AS ganancia_real
       FROM detalles_pedido d
       JOIN productos pr ON d.id_producto = pr.id
       JOIN pedidos p ON d.id_pedido = p.id_pedido
       WHERE YEAR(p.fecha_pedido) = ? AND MONTH(p.fecha_pedido) = ?
       GROUP BY pr.id, pr.nombre
       ORDER BY ganancia_real DESC
       LIMIT 10`,
      [year, mes]
    );

    res.json({
      mes: month,
      totalGanancias,
      totalGananciaReal,
      productosCantidad,
      topProductosGanancias,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Error al obtener métricas del dashboard" });
  }
});

// ── Iniciar servidor ──────────────────────────────────────────────
app.listen(PUERTO, () => {
  console.log(`Servidor corriendo en http://localhost:${PUERTO}`);
});