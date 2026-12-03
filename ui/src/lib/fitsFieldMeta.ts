import type { FieldId } from '../types';

export type Map2DFieldId =
  | 'nH'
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

export const MAP_2D_FIELDS: readonly Map2DFieldMeta[] = [
  { id: 'nH', label: 'Gas Surface Density', unit: 'log₁₀(cm⁻²)', extensive: true },
  { id: 'HI', label: 'H I Column', unit: 'log₁₀(cm⁻²)', extensive: true },
  { id: 'OVI', label: 'O VI Column', unit: 'log₁₀(cm⁻²)', extensive: true },
  { id: 'MgII', label: 'Mg II Column', unit: 'log₁₀(cm⁻²)', extensive: true },
  { id: 'CIV', label: 'C IV Column', unit: 'log₁₀(cm⁻²)', extensive: true },
  { id: 'OVII', label: 'O VII (X-Ray)', unit: 'log₁₀(cm⁻²)', extensive: true },
  { id: 'OVIII', label: 'O VIII (X-Ray)', unit: 'log₁₀(cm⁻²)', extensive: true },
  { id: 'T', label: 'Temperature', unit: 'log₁₀(K)', extensive: false },
  { id: 'Z', label: 'Metallicity', unit: 'log₁₀(Z/Z☉)', extensive: false },
  { id: 'Pth', label: 'Thermal Pressure', unit: 'log₁₀(K cm⁻³)', extensive: false },
  { id: 'K', label: 'Gas Entropy', unit: 'log₁₀(K cm²)', extensive: false },
  { id: 'vel_los', label: 'Velocity LOS', unit: 'km/s', extensive: false, signed: true },
  { id: 'velsigma_los', label: 'LOS Dispersion', unit: 'km/s', extensive: false },
] as const;

export const MAP_2D_FIELD_BY_ID: Readonly<Record<Map2DFieldId, Map2DFieldMeta>> =
  MAP_2D_FIELDS.reduce(
    (acc, item) => {
      acc[item.id] = item;
      return acc;
    },
    {} as Record<Map2DFieldId, Map2DFieldMeta>,
  );

/** Map a 3D View `FieldId` to the closest supported backend 2D projection field. */
export function mapStoreFieldTo2DField(field: FieldId): Map2DFieldId {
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
    case 'EM':
      return 'OVII';
    case 'tcool':
      return 'T';
    case 'Mach':
      return 'velsigma_los';
    case 'NeVIII':
      return 'OVI';
    default:
      return 'nH';
  }
}
