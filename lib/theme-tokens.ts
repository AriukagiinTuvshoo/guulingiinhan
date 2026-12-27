/**
 * Single source of truth for brand palette constants used ONLY outside CSS DOM
 * (e.g., Next.js Viewport themeColor, standalone serialized print/SVG exports,
 * and Three.js WebGL materials where CSS custom properties cannot be resolved).
 *
 * Every React/JSX DOM element MUST use CSS custom properties from app/tokens.css.
 */
export const BRAND_THEME_COLOR = '#103c2e';

export const PRINT_THEMES = {
  parchment: {
    bg: '#f6f2e8',
    surface: '#fffdf9',
    surfaceSubtle: '#faf6ee',
    text: '#103c2e',
    muted: '#485c53',
    accent: '#c49635',
    accentDark: '#8c6a23',
    border: '#e2d9c8',
    brand: '#103c2e',
    brandSoft: '#e8f0ec',
  },
  dark: {
    bg: '#0b120f',
    surface: '#14201b',
    surfaceSubtle: '#101a16',
    text: '#f5efe2',
    muted: '#9db1a6',
    accent: '#dfb963',
    accentDark: '#b48a34',
    border: '#253930',
    brand: '#195c46',
    brandSoft: '#163529',
  },
  royal: {
    bg: '#0f1f38',
    surface: '#1a2e4c',
    surfaceSubtle: '#132440',
    text: '#f8fafc',
    muted: '#94a3b8',
    accent: '#e2b342',
    accentDark: '#c49635',
    border: '#2b4772',
    brand: '#103c2e',
    brandSoft: '#1a365d',
  },
} as const;

export const TREE_3D_COLORS = {
  fog: 0x0d211b,
  ambient: 0xf4ecd9,
  sun: 0xfff3d4,
  fill: 0x5c8f78,
  ground: 0x102920,
  nodeSelected: 0xdfb963,
  nodeDefault: 0x1a493a,
  nodeFemale: 0x265947,
  edgeParent: 0xc49635,
  edgeSpouse: 0xdfb963,
  edgeHistory: 0x8f7a52,
  labelText: '#f5efe2',
  labelBg: '#103c2e',
} as const;

/**
 * Palette constants for standalone serialized print/SVG/PDF HTML documents
 * where browser CSS custom properties from tokens.css are not mounted.
 */
export const PRINT_EXPORT_COLORS = {
  white: '#ffffff',
  black: '#000000',
  parchmentBg: '#f6f2e8',
  parchmentCard: '#fffdf9',
  parchmentSubtle: '#faf6ee',
  parchmentBorder: '#e2d9c8',
  forestInk: '#103c2e',
  forestMid: '#1a5c46',
  forestSoft: '#e8f0ec',
  mutedInk: '#485c53',
  goldLight: '#f6e4b4',
  gold: '#c49635',
  goldBright: '#dfb963',
  goldDark: '#7d5b18',
  goldSoft: '#fbf3de',
  sealRed: '#b91c1c',
  sealRedTint: 'rgba(185, 28, 28, 0.08)',
  maleAccent: '#103c2e',
  femaleAccent: '#a17722',
  historyStroke: '#8c8374',
  darkBg: '#0b120f',
  darkSurface: '#131f1a',
  darkBorder: '#243830',
  darkText: '#f5efe2',
  darkMuted: '#9db1a6',
  royalBg: '#0f1f38',
  royalSurface: '#1a2e4c',
  royalBorder: '#2b4772',
  badgeDark: '#1c2b24',
} as const;

// Standalone family-book HTML and SVG exports cannot inherit the app stylesheet.
export type BookTheme = 'gold_foil' | 'parchment' | 'emerald' | 'obsidian';

export const BOOK_PALETTES: Record<
  BookTheme,
  {
    label: string;
    bg: string;
    pageCard: string;
    coverBg: string;
    coverInk: string;
    accent: string;
    border: string;
    ink: string;
    muted: string;
    sealBg: string;
  }
> = {
  gold_foil: {
    label: '👑 Алтлаг дэвсгэр',
    bg: '#F4E6C2',
    pageCard: '#FCF4DE',
    coverBg: 'linear-gradient(155deg, #2C1E0E 0%, #171007 52%, #2B1D0D 100%)',
    coverInk: '#F7E7BE',
    accent: '#E1B345',
    border: '#B88A2E',
    ink: '#31200E',
    muted: '#7A5A17',
    sealBg: '#9E2A22',
  },
  parchment: {
    label: '📜 Нарлаг шаазан',
    bg: '#F7F0E3',
    pageCard: '#FFFBF2',
    coverBg: 'linear-gradient(165deg, #4A2C19 0%, #2D1A0E 100%)',
    coverInk: '#F7F0E3',
    accent: '#EBD59A',
    border: '#B88A2E',
    ink: '#3B2415',
    muted: '#7A5A17',
    sealBg: '#9E2A22',
  },
  emerald: {
    label: '🌲 Хаш ногоон',
    bg: '#FBF1DC',
    pageCard: '#FFF9EC',
    coverBg: 'linear-gradient(165deg, #1F5B3F 0%, #0F3423 100%)',
    coverInk: '#FBF1DC',
    accent: '#EBD59A',
    border: '#2F6B45',
    ink: '#2A1B10',
    muted: '#6F5326',
    sealBg: '#9E2A22',
  },
  obsidian: {
    label: '✨ Өлзий алтан',
    bg: '#EFE2C4',
    pageCard: '#F8EDD3',
    coverBg: 'linear-gradient(165deg, #14100D 0%, #090705 100%)',
    coverInk: '#F1E3BE',
    accent: '#E1B345',
    border: '#C99A2E',
    ink: '#2A1B10',
    muted: '#6F5326',
    sealBg: '#9E2A22',
  },
};

export const BOOK_PRINT = {
  goldInset: 'rgba(225, 179, 69, 0.1)',
  goldRule: 'rgba(225, 179, 69, 0.45)',
  paper: '#FFFBF2',
  contrast: '#fff',
} as const;
