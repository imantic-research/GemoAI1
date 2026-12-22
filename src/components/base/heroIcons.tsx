import { forwardRef, type ComponentType } from 'react'
import type { LucideProps } from 'lucide-react'
import * as Lucide from 'lucide-react'

/**
 * Gemo icon core — v2.5, Lucide Icons for React from the roots.
 *
 * Every icon the app draws resolves to a real component exported by the
 * installed `lucide-react` package (lucide.dev/icons, ISC licence). There is
 * no hand-drawn path data anywhere in this file: the registry only names which
 * official Lucide component each internal name maps to. A name Lucide does not
 * export falls back to a visible Lucide icon, never to an empty box.
 *
 * The legacy module name (`heroIcons`) and the `HeroIcon` export stay only as
 * call-site compatibility aliases; the artwork is Lucide.
 */

export type HeroVariant = 'outline' | 'solid'

type IconComponent = ComponentType<LucideProps>

const LIB = Lucide as unknown as Record<string, IconComponent | undefined>

/** First installed Lucide component that exists — keeps the map resilient
 *  across Lucide renames (BarChart3 → ChartColumn, Wand2 → WandSparkles…). */
const pick = (...names: string[]): IconComponent => {
  for (const name of names) {
    const component = LIB[name]
    if (component) {
      return component
    }
  }
  return (LIB.Puzzle ?? LIB.Square ?? LIB.Circle)!
}

/** Internal name → official Lucide React component. */
export const HERO_REGISTRY: Record<string, IconComponent> = {
  'academic-cap': pick('GraduationCap'),
  'arrow-down': pick('ArrowDown'),
  'arrow-down-tray': pick('Download'),
  'arrow-left': pick('ArrowLeft'),
  'arrow-left-on-rectangle': pick('LogOut'),
  'arrow-path': pick('RefreshCw'),
  'rotate-ccw': pick('RotateCcw'),
  'arrow-trending-up': pick('TrendingUp'),
  'arrow-up': pick('ArrowUp'),
  'arrow-up-right': pick('ArrowUpRight'),
  'arrow-up-tray': pick('Upload'),
  'arrows-pointing-in': pick('Minimize2'),
  'arrows-pointing-out': pick('Maximize2'),
  atom: pick('Atom'),
  'bars-3': pick('Menu'),
  beaker: pick('FlaskConical'),
  bell: pick('Bell'),
  bolt: pick('Zap'),
  'book-open': pick('BookOpen'),
  brain: pick('Brain'),
  camera: pick('Camera'),
  chart: pick('ChartColumn', 'BarChart3', 'ChartNoAxesColumn'),
  'chart-bar': pick('ChartColumn', 'BarChart3', 'ChartNoAxesColumn'),
  'chart-no-axes-column': pick('ChartNoAxesColumn', 'ChartColumn', 'BarChart3'),
  'chat-bubble-oval-left': pick('MessageCircle'),
  check: pick('Check'),
  'check-badge': pick('BadgeCheck', 'BadgeCheckIcon'),
  'check-circle': pick('CircleCheck'),
  'chevron-down': pick('ChevronDown'),
  'chevron-left': pick('ChevronLeft'),
  'chevron-right': pick('ChevronRight'),
  'circle-stack': pick('Database'),
  'circle-x': pick('CircleX'),
  'clipboard-document-check': pick('ClipboardCheck'),
  'clipboard-copy': pick('ClipboardCopy'),
  'copy-check': pick('CopyCheck'),
  clock: pick('Clock'),
  cloud: pick('Cloud'),
  /* v3.1 (أمر المستخدم: أيقونات Lucide الثلاث المرسلة) — السحابة
   * الخفيفة cloudy والنجم بجانب المستخدم user-round-star وأعمدة
   * الرسم النظيفة chart-no-axes-column — كلها رسمية من Lucide. */
  cloudy: pick('Cloudy'),
  code: pick('Code'),
  'code-bracket': pick('Code'),
  'cog-6-tooth': pick('Settings'),
  'command-line': pick('Terminal'),
  'computer-desktop': pick('Monitor'),
  'cpu-chip': pick('Cpu'),
  cube: pick('Box'),
  'document-text': pick('FileText'),
  'ellipsis-horizontal': pick('Ellipsis'),
  envelope: pick('Mail'),
  eye: pick('Eye'),
  'eye-off': pick('EyeOff'),
  feather: pick('Feather'),
  film: pick('Clapperboard'),
  fire: pick('Flame'),
  flame: pick('Flame'),
  flask: pick('FlaskConical'),
  folder: pick('Folder'),
  'folder-plus': pick('FolderPlus'),
  font: pick('Type'),
  'globe-alt': pick('Globe'),
  hammer: pick('Hammer'),
  'hand-raised': pick('Hand'),
  hourglass: pick('Hourglass'),
  image: pick('Image'),
  'image-off': pick('ImageOff'),
  lifebuoy: pick('LifeBuoy'),
  'list-checks': pick('ListChecks'),
  link: pick('Link2'),
  'link-slash': pick('Unlink'),
  'lock-closed': pick('Lock'),
  'magnifying-glass': pick('Search'),
  map: pick('Map'),
  'message-circle': pick('MessageCircle'),
  mic: pick('Mic'),
  'mic-fill': pick('Mic'),
  moon: pick('Moon'),
  'no-symbol': pick('Ban'),
  palette: pick('Palette'),
  'panel-left': pick('PanelLeft'),
  'panel-left-close': pick('PanelLeftClose'),
  'paper-airplane': pick('Send'),
  'paper-clip': pick('Paperclip'),
  'paint-brush': pick('Paintbrush'),
  'pencil-square': pick('SquarePen', 'PenSquare', 'Pencil'),
  'pencil-line': pick('PencilLine'),
  photo: pick('Image'),
  play: pick('Play'),
  plug: pick('Plug'),
  plus: pick('Plus'),
  'presentation-chart-bar': pick('Presentation'),
  printer: pick('Printer'),
  'puzzle-piece': pick('Puzzle'),
  'question-mark-circle': pick('CircleHelp'),
  'rocket-launch': pick('Rocket'),
  scale: pick('Scale'),
  search: pick('Search'),
  'select-list': pick('List'),
  server: pick('Server'),
  'server-stack': pick('Server'),
  settings: pick('Settings'),
  'shield-check': pick('ShieldCheck'),
  sparkles: pick('Sparkles'),
  'speaker-wave': pick('Volume2'),
  'square-2-stack': pick('Copy'),
  'stop-fill': pick('Square'),
  sun: pick('Sun'),
  swatch: pick('Palette'),
  telescope: pick('Telescope'),
  terminal: pick('Terminal'),
  'thumb-down': pick('ThumbsDown'),
  'thumb-up': pick('ThumbsUp'),
  trash: pick('Trash2'),
  user: pick('User'),
  'user-group': pick('Users'),
  'user-round-star': pick('UserRoundStar', 'UserRoundCheck', 'UserRound', 'User'),
  'volume-off': pick('VolumeX'),
  'volume-on': pick('Volume2'),
  warning: pick('TriangleAlert', 'AlertTriangle'),
  'x-circle': pick('CircleX'),
  'x-mark': pick('X'),
}

/** Older saved names that resolve to a registry entry. */
export const DUOTONE_ALIASES: Record<string, string> = {
  'bolt-fill': 'bolt',
  'mic-fill': 'mic',
  'stop-fill': 'stop-fill',
  'image-off': 'image-off',
}

/** Lucide-style call names that resolve to a registry entry. */
export const LUCIDE_ALIASES: Record<string, string> = {
  'file-code': 'code',
  'file-image': 'image',
  'file-question': 'question-mark-circle',
  'file-text': 'document-text',
  'flask-conical': 'flask',
  'folder-icon': 'folder',
  'globe': 'globe-alt',
  'search-icon': 'search',
  'sparkles-icon': 'sparkles',
  'terminal-square': 'terminal',
  'wand-2': 'sparkles',
}

export const FALLBACK_ICON = 'puzzle-piece'

export const isHeroIconName = (name: string): boolean => name in HERO_REGISTRY

export type HeroIconProps = LucideProps & {
  name: string
  size?: number
  variant?: HeroVariant
}

/** Renders the official Lucide React icon for an internal name. */
export const HeroIcon = forwardRef<SVGSVGElement, HeroIconProps>(function HeroIcon(
  { name, size = 24, variant, strokeWidth, ...rest },
  ref
) {
  const alias = DUOTONE_ALIASES[name] ?? LUCIDE_ALIASES[name]
  const key = isHeroIconName(name) ? name : (alias as string | undefined)
  const Component = (key && HERO_REGISTRY[key]) || HERO_REGISTRY[FALLBACK_ICON]!
  const px = size
  const box = size
  return (
    <Component
      ref={ref}
      width={px}
      height={box}
      size={px}
      viewBox="0 0 24 24"
      strokeWidth={strokeWidth ?? (variant === 'solid' ? 2 : 1.75)}
      {...rest}
    />
  )
})

export const Icon = HeroIcon
