import { BadRequestException } from '@nestjs/common';
import type { RespuestaBot } from './contrato';
import { dice, filaProducto, llama, montar } from './falsos.spec';

const datos = (r: RespuestaBot) => (r.botones ?? []).flat().map((b) => b.datos);
const guardarOp = (r: RespuestaBot) => {
  const d = datos(r).find((x) => x.startsWith('guardarop:'));
  if (!d) throw new Error('la respuesta no trae botón guardarop:');
  return d;
};

function cabeEnWhatsApp(r: RespuestaBot) {
  const planos = (r.botones ?? []).flat();
  expect(planos.length).toBeLessThanOrEqual(3);
  for (const b of planos) {
    expect(b.texto.length).toBeLessThanOrEqual(20);
    expect(Buffer.byteLength(b.datos)).toBeLessThanOrEqual(64);
  }
}

describe('operaciones operativas del bot (ADR 0014: siempre con confirmación)', () => {
  it('categoría nueva: proponer → confirmar → deshacer; rechaza duplicada', async () => {
    const m = montar();
    m.prisma.categoriasFila = [{ id: 1, nombre: 'Bebidas' }];

    // Duplicada: conflicto, sin botón guardarop
    m.cola.push(
      llama('proponer_categoria', { nombre: 'bebidas' }),
      dice('Esa categoría ya existe.'),
    );
    const dup = await m.msg('crea categoría bebidas');
    expect(dup.texto).toContain('Ya existe la categoría «Bebidas»');
    expect(datos(dup)).toEqual(['cancelar']);

    // Nueva: proponer → guardar → deshacer
    m.cola.push(
      llama('proponer_categoria', { nombre: 'Cuidado Personal' }),
      dice('Listo, confirma con el botón.'),
    );
    const prop = await m.msg('crea categoría Cuidado Personal');
    cabeEnWhatsApp(prop);
    expect(prop.texto).toContain('Nueva categoría:');
    expect(prop.texto).toContain('Cuidado Personal');
    expect(m.categorias.create).not.toHaveBeenCalled();

    m.categorias.create.mockResolvedValue({
      id: 9,
      nombre: 'Cuidado Personal',
    });
    const guardada = await m.accion(guardarOp(prop));
    cabeEnWhatsApp(guardada);
    expect(m.categorias.create).toHaveBeenCalledWith({
      nombre: 'Cuidado Personal',
    });
    expect(guardada.texto).toContain('creé la categoría «Cuidado Personal»');
    expect(datos(guardada)).toContain('deshacerc:9');

    m.categorias.remove.mockResolvedValue({
      id: 9,
      nombre: 'Cuidado Personal',
    });
    const deshecha = await m.accion('deshacerc:9');
    expect(m.categorias.remove).toHaveBeenCalledWith(9);
    expect(deshecha.texto).toContain('deshice la categoría');
  });

  it('editar producto: cambia categoría, precio y agrega nueva presentación al confirmar', async () => {
    const m = montar();
    m.prisma.categoriasFila = [{ id: 7, nombre: 'Bebidas' }];
    m.prisma.productosFila = [
      filaProducto(
        5,
        'Coca Zero 1.25L',
        [{ id: 50, descripcion: 'Unidad', factor: 1, precio: 1.25 }],
        {
          por_revisar: true,
          categorias: { id: 9, nombre: 'Por revisar' },
        },
      ),
    ];

    m.cola.push(
      llama('proponer_edicion_producto', {
        producto_id: 5,
        categoria_id: 7,
        editar_presentacion: {
          presentacion_id: 50,
          precio_venta: 1.5,
          codigo_barras: '7401005111222',
        },
        nueva_presentacion: {
          descripcion: 'Paquete de 6',
          factor: 6,
          precio_venta: 8.5,
        },
      }),
      dice('Revisa el resumen y confirma.'),
    );
    const prop = await m.msg('sube coca zero a 1.50, pásala a Bebidas');
    cabeEnWhatsApp(prop);
    expect(prop.texto).toContain('Coca Zero 1.25L');
    expect(prop.texto).toContain('Por revisar → Bebidas');
    expect(prop.texto).toContain('$1.25 → $1.50');
    expect(prop.texto).toContain('Paquete de 6 (6 uds) a $8.50');

    // Huella vieja no ejecuta
    const vieja = await m.accion('guardarop:0000000000');
    expect(vieja.texto).toContain('cambió después');
    expect(m.productos.update).not.toHaveBeenCalled();

    const ok = await m.accion(guardarOp(prop));
    expect(m.productos.update).toHaveBeenCalledWith(5, {
      categoria_id: 7,
      por_revisar: false,
    });
    expect(m.presentaciones.update).toHaveBeenCalledWith(
      50,
      { precio_venta: 1.5, codigo_barras: '7401005111222' },
      1,
    );
    expect(m.presentaciones.create).toHaveBeenCalledWith({
      producto_id: 5,
      descripcion: 'Paquete de 6',
      factor_conversion: 6,
      precio_venta: 8.5,
      codigo_barras: null,
    });
    expect(ok.texto).toContain('actualicé «Coca Zero 1.25L»');
  });

  it('gasto: botones rápidos Gaveta/Bóveda, fallback sin turno abierto y Deshacer', async () => {
    const m = montar();
    m.prisma.categoriasGastoFila = [{ id: 3, nombre: 'Servicios' }];

    m.cola.push(
      llama('proponer_gasto', {
        descripcion: 'Recibo de luz',
        monto: 25,
        origen_fondos: null,
        categoria_gasto_id: 3,
      }),
      dice('¿De dónde salió: Gaveta o Bóveda?'),
    );
    const p1 = await m.msg('pagué 25 de luz');
    cabeEnWhatsApp(p1);
    expect(datos(p1)).toEqual([
      'origenop:GAVETA',
      'origenop:BOVEDA',
      'cancelar',
    ]);

    // Elige Gaveta pero no hay turno abierto → pide Bóveda sin perder borrador
    const pGaveta = await m.accion('origenop:GAVETA');
    m.movimientos.create.mockRejectedValueOnce(
      new BadRequestException('No hay turno de caja abierto'),
    );
    const sinTurno = await m.accion(guardarOp(pGaveta));
    expect(sinTurno.texto).toContain('No hay caja abierta');
    expect(datos(sinTurno)).toEqual([
      'origenop:GAVETA',
      'origenop:BOVEDA',
      'cancelar',
    ]);

    // Elige Bóveda → guarda → deshace
    const pBoveda = await m.accion('origenop:BOVEDA');
    m.movimientos.create.mockResolvedValue({ id: 44, avisos: [] });
    const guardado = await m.accion(guardarOp(pBoveda));
    expect(m.movimientos.create).toHaveBeenCalledWith(
      {
        tipo_movimiento: 'EGRESO_OPERATIVO',
        monto: 25,
        descripcion: 'Recibo de luz',
        origen_fondos: 'BOVEDA',
        categoria_gasto_id: 3,
      },
      1,
    );
    expect(datos(guardado)).toContain('deshacerm:44');

    m.prisma.movimientosFila = [
      { id: 44, usuario_id: 1, anulado: false, fecha: new Date() },
    ];
    m.movimientos.anular.mockResolvedValue({ avisos: [] });
    const deshecho = await m.accion('deshacerm:44');
    expect(m.movimientos.anular).toHaveBeenCalledWith(
      44,
      'Deshecho desde Telegram',
      1,
    );
    expect(deshecho.texto).toContain('deshice el gasto #44');
  });

  it('abono a proveedor: consulta deudas, valida tope y registra abono', async () => {
    const m = montar();
    m.prisma.cuentasFila = [
      {
        id: 12,
        compra_id: 8,
        acreedor: 'La Fuente',
        saldo_pendiente: 80,
        monto_deuda: 100,
        fecha_creacion: new Date('2026-12-01'),
      },
    ];

    // Excede saldo → conflicto
    m.cola.push(
      llama('ver_deudas', { proveedor: 'fuente' }),
      llama('proponer_abono', { cuenta_id: 12, monto: 95, origen: 'BOVEDA' }),
      dice('Ese monto pasa de lo que debes.'),
    );
    const exceso = await m.msg('aboné 95 a La Fuente de la bóveda');
    expect(exceso.texto).toContain('pasa de lo que debes ($80.00)');
    expect(datos(exceso)).toEqual(['cancelar']);

    // Monto válido → confirmar
    m.cola.push(
      llama('proponer_abono', { cuenta_id: 12, monto: 50, origen: 'BOVEDA' }),
      dice('Confirma con el botón.'),
    );
    const prop = await m.msg('perdón, fueron 50');
    cabeEnWhatsApp(prop);
    expect(prop.texto).toContain('Queda debiendo: $30.00');

    m.cuentas.abonar.mockResolvedValue({
      cuenta: { acreedor: 'La Fuente' },
      saldo_pendiente: 30,
      avisos: [],
    });
    const ok = await m.accion(guardarOp(prop));
    expect(m.cuentas.abonar).toHaveBeenCalledWith(
      12,
      { monto: 50, origen: 'BOVEDA', nota: null },
      1,
    );
    expect(ok.texto).toContain('Saldo restante: $30.00');
  });

  it('ajuste de inventario (merma FIFO y sobrante) + Deshacer merma', async () => {
    const m = montar();
    m.prisma.productosFila = [
      filaProducto(2, 'Yogurt fresa', [
        { id: 20, descripcion: 'Unidad', factor: 1, precio: 1 },
      ]),
    ];
    m.prisma.stock.set(2, 5);
    m.prisma.lotesFila = [
      { id: 101, producto_id: 2, cantidad_disponible: 2 },
      { id: 102, producto_id: 2, cantidad_disponible: 3 },
    ];

    // Merma mayor al stock → conflicto
    m.cola.push(
      llama('proponer_ajuste', {
        producto_id: 2,
        cantidad: 8,
        tipo_ajuste: 'VENCIDO',
      }),
      dice('Solo quedan 5 unidades.'),
    );
    const exceso = await m.msg('se vencieron 8 yogures');
    expect(exceso.texto).toContain('Solo quedan 5 unidades');
    expect(datos(exceso)).toEqual(['cancelar']);

    // Merma válida sobre 1 lote (2 uds) → confirmar → deshacer
    m.cola.push(
      llama('proponer_ajuste', {
        producto_id: 2,
        cantidad: 2,
        tipo_ajuste: 'VENCIDO',
        justificacion: 'caducados',
      }),
      dice('Confirma la merma.'),
    );
    const prop = await m.msg('fueron 2 yogures vencidos');
    cabeEnWhatsApp(prop);
    expect(prop.texto).toContain('Stock: 5 → 3');

    m.ajustes.create.mockResolvedValue({
      id: 77,
      costo_asumido: 1.4,
      lotes_inventario: { productos: { nombre: 'Yogurt fresa' } },
    });
    const ok = await m.accion(guardarOp(prop));
    expect(m.ajustes.create).toHaveBeenCalledWith(
      {
        lote_id: 101,
        cantidad_ajustada: 2,
        tipo_ajuste: 'VENCIDO',
        justificacion: 'caducados',
      },
      1,
      'ADMIN',
    );
    expect(ok.texto).toContain('pérdida $1.40');
    expect(datos(ok)).toContain('deshacera:77');

    m.prisma.ajustesFila = [
      { id: 77, usuario_id: 1, anulado: false, fecha: new Date() },
    ];
    m.ajustes.anular.mockResolvedValue({});
    const deshecha = await m.accion('deshacera:77');
    expect(m.ajustes.anular).toHaveBeenCalledWith(
      77,
      'Deshecho desde Telegram',
      1,
    );
    expect(deshecha.texto).toContain('deshice la merma #77');
  });

  it('consultas de negocio: resumen_negocio y listar_categorias_gasto', async () => {
    const m = montar();
    m.prisma.productosFila = [
      filaProducto(1, 'Coca', [
        { id: 10, descripcion: 'Unidad', factor: 1, precio: 1 },
      ]),
    ];
    m.prisma.categoriasGastoFila = [{ id: 1, nombre: 'Luz' }];
    m.reportes.getEstadoResultados.mockResolvedValue({
      total_ventas_completadas: 12,
      ingreso_bruto_ventas: 85.5,
      devoluciones: 0,
      costo_de_ventas_fifo: 55,
      utilidad_bruta: 30.5,
      gastos_operativos: 5,
      mermas_inventario: 0,
      utilidad_neta: 25.5,
      ticket_promedio: 7.13,
    });
    m.reportes.getProductosTop.mockResolvedValue([
      { nombre: 'Coca', unidades_vendidas: 10, ingreso: 10 },
    ]);

    m.cola.push(
      llama('resumen_negocio', { periodo: 'hoy' }),
      dice('Hoy llevas 12 ventas por $85.50 y ganancia neta de $25.50.'),
    );
    const r = await m.msg('¿cómo vamos hoy?');
    expect(r.texto).toContain('$85.50');
    expect(m.reportes.getEstadoResultados).toHaveBeenCalledTimes(1);
    expect(m.reportes.getProductosTop).toHaveBeenCalledTimes(1);
  });
});
