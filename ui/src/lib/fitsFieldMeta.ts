import type { FieldId } from '../types';

export type Map2DFieldId =
  | 'nH'
  | 'sigma_gas'
  | 'sigma_gas_cgs'
  | 'HI'
  | 'OVI'
  | 'MgII'
  | 'CIV'
  | 'OVII'
  | 'OVIII'
  | 'T'
  | 'Z'
  | 'Pth'
  | 'K'
  | 'vel_los'
  | 'velsigma_los';

export interface Map2DFieldMeta {
  id: Map2DFieldId;
  label: string;
  unit: string;
  extensive: boolean;
  signed?: boolean;
}

export const MAP_2D_FIELDS: readonly Map2DFieldMeta[] = Object.freeze([
  Object.freeze({ id: 'nH', label: 'Hydrogen Column', unit: 'log₁₀(cm⁻²)', extensive: true }),
  Object.freeze({ id: 'sigma_gas', label: 'Gas Surface Density', unit: 'log₁₀(M☉ kpc⁻²)', extensive: true }),
  Object.freeze({ id: 'sigma_gas_cgs', label: 'Gas Surface Density cgs', unit: 'log₁₀(g cm⁻²)', extensive: true }),
  Object.freeze({ id: 'HI', label: 'H I Column', unit: 'log₁₀(cm⁻²)', extensive: true }),
  Object.freeze({ id: 'OVI', label: 'O VI Column', unit: 'log₁₀(cm⁻²)', extensive: true }),
  Object.freeze({ id: 'MgII', label: 'Mg II Column', unit: 'log₁₀(cm⁻²)', extensive: true }),
  Object.freeze({ id: 'CIV', label: 'C IV Column', unit: 'log₁₀(cm⁻²)', extensive: true }),
  Object.freeze({ id: 'OVII', label: 'O VII (X-Ray)', unit: 'log₁₀(cm⁻²)', extensive: true }),
  Object.freeze({ id: 'OVIII', label: 'O VIII (X-Ray)', unit: 'log₁₀(cm⁻²)', extensive: true }),
  Object.freeze({ id: 'T', label: 'Temperature', unit: 'log₁₀(K)', extensive: false }),
  Object.freeze({ id: 'Z', label: 'Metallicity', unit: 'log₁₀(Z/Z☉)', extensive: false }),
  Object.freeze({ id: 'Pth', label: 'Thermal Pressure', unit: 'log₁₀(K cm⁻³)', extensive: false }),
  Object.freeze({ id: 'K', label: 'Gas Entropy', unit: 'log₁₀(keV cm²)', extensive: false }),
  Object.freeze({ id: 'vel_los', label: 'Velocity LOS', unit: 'km/s', extensive: false, signed: true }),
  Object.freeze({ id: 'velsigma_los', label: 'LOS Dispersion', unit: 'km/s', extensive: false }),
] as const);

export const MAP_2D_FIELD_BY_ID: Readonly<Record<Map2DFieldId, Map2DFieldMeta>> =
  Object.freeze(
    MAP_2D_FIELDS.reduce(
      (acc, item) => {
        acc[item.id] = item;
        return acc;
      },
      Object.create(null) as Record<Map2DFieldId, Map2DFieldMeta>,
    ),
  );

/** Name of what a map shows: a column field averaged or sliced along the line of sight is a density. */
export function mapQuantityLabel(label: string, unit: string): string {
  return /⁻³|\^-3/.test(unit) ? label.replace(/ Column$| \(X-Ray\)$/, ' Density').replace('Surface Density', 'Density') : label;
}

/** Map a 3D View `FieldId` to the same 2D field, or null when 2D Maps has no map of that quantity (never a proxy). */
export function mapStoreFieldTo2DField(field: FieldId): Map2DFieldId | null {
  switch (field) {
    case 'nH':
    case 'HI':
    case 'OVI':
    case 'MgII':
    case 'CIV':
    case 'OVII':
    case 'OVIII':
    case 'T':
    case 'Z':
    case 'Pth':
    case 'K':
      return field;
    default:
      return null;
  }
}
