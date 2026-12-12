import { ConflictException } from '@nestjs/common';
import { CATEGORIA_POR_REVISAR, ProductosService } from './productos.service';

describe('ProductosService.createPorRevisar', () => {
  const montar = (codigoExistente?: { codigo: string; producto: string }) => {
    const prisma = {
      categorias: {
        upsert: jest.fn().mockResolvedValue({ id: 9 }),
      },
      presentaciones: {
        findUnique: jest.fn(({ where }: { where: { codigo_barras: string } }) =>
          Promise.resolve(
            codigoExistente && where.codigo_barras === codigoExistente.codigo
              ? { productos: { nombre: codigoExistente.producto } }
              : null,
          ),
        ),
      },
      productos: {
        create: jest.fn((args: unknown) => Promise.resolve({ id: 1, args })),
      },
    };
    return { prisma, servicio: new ProductosService(prisma as never) };
  };

  const unidad = {
    descripcion: 'Unidad',
    factor_conversion: 1,
    precio_venta: 0.25,
    codigo_barras: '111',
  };
  const paquete = {
    descripcion: 'Paquete de 3',
    factor_conversion: 3,
    precio_venta: 0.65,
    codigo_barras: null,
  };

  it('crea el producto "por revisar" con todas sus presentaciones', async () => {
    const { prisma, servicio } = montar();
    await servicio.createPorRevisar('Colas de cabello', [unidad, paquete]);
    expect(prisma.categorias.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { nombre: CATEGORIA_POR_REVISAR } }),
    );
    const data = (
      prisma.productos.create.mock.calls[0][0] as {
        data: {
          nombre: string;
          categoria_id: number;
          por_revisar: boolean;
          presentaciones: { create: unknown[] };
        };
      }
    ).data;
    expect(data.nombre).toBe('Colas de cabello');
    expect(data.categoria_id).toBe(9);
    expect(data.por_revisar).toBe(true);
    expect(data.presentaciones.create).toEqual([
      {
        descripcion: 'Unidad',
        factor_conversion: 1,
        precio_venta: 0.25,
        codigo_barras: '111',
      },
      {
        descripcion: 'Paquete de 3',
        factor_conversion: 3,
        precio_venta: 0.65,
        codigo_barras: null,
      },
    ]);
  });

  it('un código de barras repetido da 409 con el nombre y no crea nada', async () => {
    const { prisma, servicio } = montar({ codigo: '111', producto: 'Pepsi' });
    await expect(servicio.createPorRevisar('Colas', [unidad])).rejects.toThrow(
      new ConflictException('Ese código de barras ya es de «Pepsi»'),
    );
    expect(prisma.productos.create).not.toHaveBeenCalled();
  });

  it('el mismo código en dos presentaciones da 409', async () => {
    const { prisma, servicio } = montar();
    await expect(
      servicio.createPorRevisar('Colas', [
        unidad,
        { ...paquete, codigo_barras: '111' },
      ]),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.productos.create).not.toHaveBeenCalled();
  });
});
