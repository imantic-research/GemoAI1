export type ThreeDType = 'web' | 'modeling' | 'printing'

type ThreeDTypeSpec = {
  id: ThreeDType
  instruction: string
}

const THREE_D_TYPES: Record<ThreeDType, ThreeDTypeSpec> = {
  web: {
    id: 'web',
    instruction:
      '[3D Web] Build this as a real interactive 3D web scene: one self-contained HTML file using three.js loaded from CDN via an import map, with OrbitControls, a full-viewport responsive canvas, tasteful lighting and materials, and a small HUD with the scene name. Verify the scene logic, then deliver the file in-chat as one fenced code block with the exact filename.',
  },
  modeling: {
    id: 'modeling',
    instruction:
      '[3D Modeling] Model this as a real 3D model: compute a clean OBJ mesh (vertices + faces) from parametric geometry, worked out exactly in this reply — no placeholder data. Verify the vertex and face counts, then deliver the .obj file in-chat as one fenced code block with the exact filename.',
  },
  printing: {
    id: 'printing',
    instruction:
      '[3D Printing] Create a real printable model: generate a watertight ASCII STL (manifold triangles, sensible overall size in millimeters, a flat bottom so it prints without supports), computing the mesh exactly in this reply. Verify the mesh, then deliver the .stl file in-chat as one fenced code block with the exact filename.',
  },
}

const THREE_D_CONTRACT = [
  'THREE D BUILD CONTRACT (@3d turn — you are REQUIRED to produce the real deliverable file in this reply)',
  'The user wants a real 3D deliverable. Pick exactly ONE deliverable type from the request:',
  `- WEB SCENE: ${THREE_D_TYPES.web.instruction}`,
  `- 3D MODEL: ${THREE_D_TYPES.modeling.instruction}`,
  `- PRINTABLE: ${THREE_D_TYPES.printing.instruction}`,
  'Type inference: interactive/animated/visual scene → WEB; a mesh file (.obj) → MODEL; .stl or "printable/print for 3d printer" → PRINTABLE. Default to WEB when the request is ambiguous. Never deliver a placeholder, a description, or a mockup in place of the file — the deliverable file itself is required, verified, then delivered in-chat as one fenced code block with the exact filename.',
].join('\n')

export const buildThreeDPrompt = (): string => THREE_D_CONTRACT

export const THREE_D_TOKEN = '@3d'

export type ThreeDTemplate = {
  id: string
  title: string
  type: ThreeDType
  prompt: string
}

export const THREE_D_TEMPLATES: ThreeDTemplate[] = [
  {
    id: 'solar-system',
    title: 'Solar System',
    type: 'web',
    prompt:
      'An interactive solar system with the sun, all eight planets on properly scaled orbits, adjustable time speed and clickable planets showing a fact card.',
  },
  {
    id: 'night-city',
    title: 'Night City',
    type: 'web',
    prompt:
      'A neon night city flythrough: procedural buildings with lit windows, wet-street reflections, moving car lights and cinematic fog.',
  },
  {
    id: 'product-studio',
    title: 'Product Studio',
    type: 'web',
    prompt:
      'A 360° product viewer studio: a product pedestal with studio three-point lighting, drag to rotate, zoom, and switchable material presets (matte, metal, glass).',
  },
  {
    id: 'dna-helix',
    title: 'DNA Helix',
    type: 'web',
    prompt:
      'An animated DNA double helix with labeled base pairs (A-T, C-G) color-coded, a rotation control and a button to unzip the strands.',
  },
  {
    id: 'chess-set',
    title: 'Chess Set',
    type: 'modeling',
    prompt:
      'A complete chess set as OBJ models: all six piece types with correct silhouettes (pawn, rook, knight, bishop, queen, king) plus the board, each as a separate object in one file.',
  },
  {
    id: 'gear-assembly',
    title: 'Gear Assembly',
    type: 'modeling',
    prompt:
      'Meshing spur gears as OBJ: three gears with correct involute-ish teeth (12, 20 and 28 teeth), aligned so they mesh, plus a simple mounting plate.',
  },
  {
    id: 'desk-organizer',
    title: 'Desk Organizer',
    type: 'printing',
    prompt:
      'A printable desk organizer: pen holder with 6 slots, phone stand at a 60° angle, and a shallow tray for clips; overall 160 × 90 × 90 mm with 2 mm walls.',
  },
]
