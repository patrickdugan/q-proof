import { qproofStyle } from './qproofStyle';

export const walletColors = [
  { id: 'lime', label: 'Lime', accent: qproofStyle.surface.accent, surface: '#263c25', glow: '#8fff53' },
  { id: 'mint', label: 'Mint', accent: '#87fbd0', surface: '#1e3d34', glow: '#52e7b6' },
  { id: 'sky', label: 'Sky', accent: '#9cdaff', surface: '#21384b', glow: '#58baff' },
  { id: 'violet', label: 'Violet', accent: '#cdbeff', surface: '#352d49', glow: '#a488ff' },
  { id: 'amber', label: 'Amber', accent: '#ffda8b', surface: '#463720', glow: '#ffb64f' },
  { id: 'rose', label: 'Rose', accent: '#ffb5ce', surface: '#452b37', glow: '#ff78ae' },
  { id: 'aqua', label: 'Aqua', accent: '#8cecf1', surface: '#203c40', glow: '#53dce5' },
  { id: 'peach', label: 'Peach', accent: '#ffc0a1', surface: '#433025', glow: '#ff976b' },
  { id: 'lilac', label: 'Lilac', accent: '#edb9ff', surface: '#422e49', glow: '#d389f8' },
] as const;

export type QProofWalletColor = (typeof walletColors)[number];
export type QProofWalletColorId = QProofWalletColor['id'];

export function getWalletColor(id?: string, index = 0): QProofWalletColor {
  return walletColors.find(color => color.id === id) ?? walletColors[Math.max(0, index) % walletColors.length];
}
