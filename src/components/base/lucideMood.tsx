import { forwardRef, type ForwardRefExoticComponent, type RefAttributes } from 'react'
import type { LucideProps } from 'lucide-react'
import { HeroIcon } from './heroIcons.js'

/**
 * نظام أيقونات Gemo v2.4 — إعادة بناء من الجذور على Heroicons الرسمية
 * (Tailwind Labs — نفس مجموعة https://www.shadcn.io/icons/heroicons).
 *
 * كل أيقونة lucide كانت مستخدمة في التطبيق لها مقابل رسمي واحد هنا بنفس
 * اسم التصدير (والأسماء المستعارة نفسها)، وكلها ترسم المسار الرسمي حرفياً
 * من حزمة heroicons المنشورة (24/outline بوزن 1.5) بنفس الوسائط
 * (size / className / strokeWidth…) — بلا أي رسم يدوي.
 *
 * الاستبدال ميكانيكي: أي ملف كان يستورد من 'lucide-react' يستورد الآن من
 * '../base/lucideMood.js' — بلا أي تغيير في الاستخدام.
 */

export type { LucideProps, LucideIcon } from 'lucide-react'

type HeroComponent = ForwardRefExoticComponent<Omit<LucideProps, 'ref'> & RefAttributes<SVGSVGElement>>

const makeLucideHero =
  (heroName: string) =>
  /* eslint-disable react-refresh/only-export-components */
  forwardRef<SVGSVGElement, LucideProps>((props, ref) => {
    const { size = 24, ...rest } = props
    return <HeroIcon ref={ref} name={heroName} size={typeof size === 'number' ? size : 24} {...rest} />
  })

const defineHero = (heroName: string): HeroComponent => {
  const Component = makeLucideHero(heroName)
  Component.displayName = `HeroIcon(${heroName})`
  return Component as HeroComponent
}

// ---- الأسماء المُستخدمة فعلاً في التطبيق (بنفس أسماء الاستيراد) —
// القيمة = الاسم الرسمي في سجل Heroicons.
export const Globe = defineHero('globe-alt')
export const Mail = defineHero('envelope')
export const ChevronLeft = defineHero('chevron-left')
export const ChevronRight = defineHero('chevron-right')
export const ArrowLeft = defineHero('arrow-left')
export const ArrowUp = defineHero('arrow-up')
export const ArrowDown = defineHero('arrow-down')
export const ArrowUpIcon = defineHero('arrow-up')
export const Compass = defineHero('map')
export const Presentation = defineHero('presentation-chart-bar')
export const Telescope = defineHero('rocket-launch')
export const Clapperboard = defineHero('film')
export const ImagePlus = defineHero('photo')
export const Image = defineHero('photo')
export const ImageIcon = Image
export const ImageOff = defineHero('photo')
export const CheckIcon = defineHero('check')
export const ChevronDownIcon = defineHero('chevron-down')
export const BrainIcon = defineHero('brain')
export const ZapIcon = defineHero('bolt')
export const Pencil = defineHero('pencil-square')
export const BookOpenIcon = defineHero('book-open')
export const BookOpen = defineHero('book-open')
export const CircleXIcon = defineHero('x-circle')
export const CircleCheckIcon = defineHero('check-circle')
export const CircleIcon = defineHero('ellipsis-horizontal')
export const CircleHelp = defineHero('question-mark-circle')
export const CopyIcon = defineHero('square-2-stack')
export const DatabaseIcon = defineHero('circle-stack')
export const Database = defineHero('circle-stack')
export const DownloadIcon = defineHero('arrow-down-tray')
export const Download = defineHero('arrow-down-tray')
export const Upload = defineHero('arrow-up-tray')
// v2.8 — قائمة «+» الجديدة (صور الجهاز / مستند / كاميرا): أيقونة كاميرا
// رسمية من سجل Heroicons (المسار المعتمد موجود في heroicons-official.json).
export const Camera = defineHero('camera')
export const Paperclip = defineHero('paper-clip')
export const FileCodeIcon = defineHero('code-bracket')
export const FileImageIcon = defineHero('photo')
export const FileQuestionIcon = defineHero('question-mark-circle')
export const FileTextIcon = defineHero('document-text')
export const FileText = defineHero('document-text')
export const FlaskConicalIcon = defineHero('beaker')
export const FolderIcon = defineHero('folder')
export const FolderPlusIcon = defineHero('folder-plus')
export const GlobeIcon = defineHero('globe-alt')
export const HourglassIcon = defineHero('clock')
export const ListChecksIcon = defineHero('clipboard-document-check')
// v-next — أيقونات Lucide الرسمية لرأس السايدبار: اختيار المحادثات
// (ListChecks) وطي اللوحة (PanelLeftClose).
export const ListChecks = defineHero('list-checks')
export const PanelLeftClose = defineHero('panel-left-close')
export const LockIcon = defineHero('lock-closed')
export const Lock = defineHero('lock-closed')
export const LifeBuoyIcon = defineHero('lifebuoy')
export const LifeBuoy = defineHero('lifebuoy')
export const Minimize2Icon = defineHero('arrows-pointing-in')
export const Maximize2 = defineHero('arrows-pointing-out')
export const MonitorIcon = defineHero('computer-desktop')
export const Monitor = defineHero('computer-desktop')
export const PuzzleIcon = defineHero('puzzle-piece')
export const SearchIcon = defineHero('magnifying-glass')
export const SearchXIcon = defineHero('x-circle')
export const Search = defineHero('magnifying-glass')
export const ShieldCheckIcon = defineHero('shield-check')
export const ShieldCheck = defineHero('shield-check')
export const SparklesIcon = defineHero('sparkles')
export const Sparkles = defineHero('sparkles')
export const TerminalSquareIcon = defineHero('command-line')
export const UsersIcon = defineHero('user-group')
export const Wand2Icon = defineHero('sparkles')
export const Ban = defineHero('no-symbol')
export const RefreshCw = defineHero('arrow-path')
export const Eye = defineHero('eye')
export const Printer = defineHero('printer')
export const UserRound = defineHero('user')
export const UserRoundIcon = defineHero('user')
export const User = defineHero('user')
export const Settings = defineHero('cog-6-tooth')
export const SettingsIcon = Settings
export const LogOut = defineHero('arrow-left-on-rectangle')
export const LogOutIcon = LogOut
export const Trash2 = defineHero('trash')
export const Trash2Icon = Trash2
export const BarChart3 = defineHero('chart-bar')
// v3.1 — الأيقونة الرسمية المرسلة من المستخدم (Lucide chart-no-axes-column):
// كانت ترسم chart-bar خطأً؛ صارت رسمها الحقيقي النظيف (3 أعمدة بلا محاور).
export const ChartNoAxesColumn = defineHero('chart-no-axes-column')
// v3.1 — أيقونة قائمة الإعدادات تبع المزودين: السحابة الخفيفة الرسمية.
export const Cloudy = defineHero('cloudy')
// v3.1 — أيقونة صفحة الشخصية: المستخدم بنجمة الرسمية.
export const UserRoundStar = defineHero('user-round-star')
export const Bell = defineHero('bell')
export const AudioLines = defineHero('speaker-wave')
export const Hand = defineHero('hand-raised')
export const Moon = defineHero('moon')
export const Sun = defineHero('sun')
export const Coffee = defineHero('fire')
export const Palette = defineHero('swatch')
export const Save = defineHero('check-badge')
export const Server = defineHero('server-stack')
export const TrendingUp = defineHero('arrow-trending-up')
export const Volume2 = defineHero('speaker-wave')
export const X = defineHero('x-mark')
export const Scaling = defineHero('arrows-pointing-out')
export const PlayIcon = defineHero('play')
export const PlusIcon = defineHero('plus')
export const Box = defineHero('cube')
export const Link2Icon = defineHero('link')
export const UnlinkIcon = defineHero('link-slash')
export const Scale = defineHero('scale')
// v3.0 (أمر «هذه ايقونه و اسمها brain») — Brain صارت دماغ Lucide الرسمي
// الحقيقي (نفس مسار الـ SVG المرسل من المستخدم حرفياً) بعد أن كانت
// قبعة تخرج — والاسم المُصدَّر هو brain.
export const Brain = defineHero('brain')
// v3.0 — أيقونة الذاكرة في كل الواجهة (قائمة الحساب + عمود الإعدادات):
// دماغ brain نفسها — واحدة موحدة بدل cpu-chip.
export const MemoryChip = Brain
export const ChevronRightIcon = ChevronRight
export const MailIcon = Mail
