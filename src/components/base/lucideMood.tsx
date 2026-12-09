import { forwardRef, type ForwardRefExoticComponent, type RefAttributes } from 'react'
import * as Lucide from 'lucide-react'
import type { LucideProps } from 'lucide-react'
import { useIconMood } from './iconMood.js'
import { DuotoneIcon } from './duotoneIcons.js'

/**
 * v0.7.1 — Icon mood UI: بديل drop-in لموديول lucide-react.
 *
 * كل أيقونة lucide مستخدمة في التطبيق لها غلاف هنا بنفس الاسم (والأسماء
 * المستعارة نفسها): في «Stable mood UI» يُعاد مكوّن lucide الأصلي كما هو
 * حرفياً؛ وفي «Beta mood UI» يُعاد مقابله من مجموعة Streamline Freehand
 * Duotone بنفس الوسائط (size / className / strokeWidth…).
 *
 * الاستبدال ميكانيكي: أي ملف كان يستورد من 'lucide-react' يستورد الآن من
 * '../base/lucideMood.js' — بلا أي تغيير في الاستخدام.
 */

export type { LucideProps, LucideIcon } from 'lucide-react'

type MoodComponent = ForwardRefExoticComponent<Omit<LucideProps, 'ref'> & RefAttributes<SVGSVGElement>>

const makeLucideMood = (
  Stable: MoodComponent,
  duotoneName: string
): MoodComponent => {
  const MoodIcon = forwardRef<SVGSVGElement, LucideProps>((props, ref) => {
    const mood = useIconMood()
    if (mood === 'beta') {
      const { size = 24, ...rest } = props
      return <DuotoneIcon ref={ref} name={duotoneName} size={size} {...rest} />
    }
    return <Stable ref={ref} {...props} />
  })
  MoodIcon.displayName = `LucideMood(${duotoneName})`
  return MoodIcon as MoodComponent
}

// ---- الأسماء المُستخدمة فعلاً في التطبيق (بنفس أسماء الاستيراد) ----
export const Globe = makeLucideMood(Lucide.Globe, 'globe')
export const Mail = makeLucideMood(Lucide.Mail, 'mail')
export const ChevronLeft = makeLucideMood(Lucide.ChevronLeft, 'chevron-left')
export const ChevronRight = makeLucideMood(Lucide.ChevronRight, 'chevron-right')
export const ArrowLeft = makeLucideMood(Lucide.ArrowLeft, 'arrow-left')
export const ArrowUp = makeLucideMood(Lucide.ArrowUp, 'arrow-up')
export const ArrowDown = makeLucideMood(Lucide.ArrowDown, 'arrow-down')
export const ArrowUpIcon = makeLucideMood(Lucide.ArrowUpIcon, 'arrow-up')
export const Compass = makeLucideMood(Lucide.Compass, 'compass')
export const Presentation = makeLucideMood(Lucide.Presentation, 'presentation')
export const Telescope = makeLucideMood(Lucide.Telescope, 'telescope')
export const Clapperboard = makeLucideMood(Lucide.Clapperboard, 'clapperboard')
export const ImagePlus = makeLucideMood(Lucide.ImagePlus, 'image-plus')
export const Image = makeLucideMood(Lucide.Image, 'image')
export const ImageIcon = Image
export const ImageOff = makeLucideMood(Lucide.ImageOff, 'image-off')
export const CheckIcon = makeLucideMood(Lucide.CheckIcon, 'check')
export const ChevronDownIcon = makeLucideMood(Lucide.ChevronDownIcon, 'chevron-down')
export const BrainIcon = makeLucideMood(Lucide.BrainIcon, 'brain')
export const ZapIcon = makeLucideMood(Lucide.ZapIcon, 'zap')
export const Pencil = makeLucideMood(Lucide.Pencil, 'edit')
export const BookOpenIcon = makeLucideMood(Lucide.BookOpenIcon, 'book-open')
export const BookOpen = makeLucideMood(Lucide.BookOpen, 'book-open')
export const CircleXIcon = makeLucideMood(Lucide.CircleXIcon, 'circle-x')
export const CircleCheckIcon = makeLucideMood(Lucide.CircleCheckIcon, 'circle-check')
export const CircleIcon = makeLucideMood(Lucide.CircleIcon, 'circle')
export const CircleHelp = makeLucideMood(Lucide.CircleHelp, 'circle-help')
export const CopyIcon = makeLucideMood(Lucide.CopyIcon, 'copy')
export const DatabaseIcon = makeLucideMood(Lucide.DatabaseIcon, 'database')
export const Database = makeLucideMood(Lucide.Database, 'database')
export const DownloadIcon = makeLucideMood(Lucide.DownloadIcon, 'download')
export const Download = makeLucideMood(Lucide.Download, 'download')
export const Upload = makeLucideMood(Lucide.Upload, 'upload')
export const FileCodeIcon = makeLucideMood(Lucide.FileCodeIcon, 'file-code')
export const FileImageIcon = makeLucideMood(Lucide.FileImageIcon, 'file-image')
export const FileQuestionIcon = makeLucideMood(Lucide.FileQuestionIcon, 'file-question')
export const FileTextIcon = makeLucideMood(Lucide.FileTextIcon, 'file-text')
export const FileText = makeLucideMood(Lucide.FileText, 'file-text')
export const FlaskConicalIcon = makeLucideMood(Lucide.FlaskConicalIcon, 'flask')
export const FolderIcon = makeLucideMood(Lucide.FolderIcon, 'folder')
export const FolderPlusIcon = makeLucideMood(Lucide.FolderPlusIcon, 'folder-plus')
export const GlobeIcon = makeLucideMood(Lucide.GlobeIcon, 'globe')
export const HourglassIcon = makeLucideMood(Lucide.HourglassIcon, 'hourglass')
export const ListChecksIcon = makeLucideMood(Lucide.ListChecksIcon, 'list-checks')
export const LockIcon = makeLucideMood(Lucide.LockIcon, 'lock')
export const Lock = makeLucideMood(Lucide.Lock, 'lock')
export const LifeBuoyIcon = makeLucideMood(Lucide.LifeBuoyIcon, 'life-buoy')
export const LifeBuoy = makeLucideMood(Lucide.LifeBuoy, 'life-buoy')
export const Minimize2Icon = makeLucideMood(Lucide.Minimize2Icon, 'minimize')
export const Maximize2 = makeLucideMood(Lucide.Maximize2, 'maximize')
export const MonitorIcon = makeLucideMood(Lucide.MonitorIcon, 'monitor')
export const Monitor = makeLucideMood(Lucide.Monitor, 'monitor')
export const PuzzleIcon = makeLucideMood(Lucide.PuzzleIcon, 'puzzle')
export const SearchIcon = makeLucideMood(Lucide.SearchIcon, 'search')
export const SearchXIcon = makeLucideMood(Lucide.SearchXIcon, 'search-x')
export const Search = makeLucideMood(Lucide.Search, 'search')
export const ShieldCheckIcon = makeLucideMood(Lucide.ShieldCheckIcon, 'shield-check')
export const ShieldCheck = makeLucideMood(Lucide.ShieldCheck, 'shield-check')
export const SparklesIcon = makeLucideMood(Lucide.SparklesIcon, 'sparkles')
export const Sparkles = makeLucideMood(Lucide.Sparkles, 'sparkles')
export const TerminalSquareIcon = makeLucideMood(Lucide.TerminalSquareIcon, 'terminal')
export const UsersIcon = makeLucideMood(Lucide.UsersIcon, 'users')
export const Wand2Icon = makeLucideMood(Lucide.Wand2Icon, 'wand')
export const Ban = makeLucideMood(Lucide.Ban, 'ban')
export const RefreshCw = makeLucideMood(Lucide.RefreshCw, 'refresh')
export const Eye = makeLucideMood(Lucide.Eye, 'eye')
export const Printer = makeLucideMood(Lucide.Printer, 'printer')
export const UserRound = makeLucideMood(Lucide.UserRound, 'user-round')
export const UserRoundIcon = makeLucideMood(Lucide.UserRoundIcon, 'user-round')
export const User = makeLucideMood(Lucide.User, 'user')
export const Settings = makeLucideMood(Lucide.Settings, 'settings')
export const SettingsIcon = Settings
export const LogOut = makeLucideMood(Lucide.LogOut, 'log-out')
export const LogOutIcon = LogOut
export const Trash2 = makeLucideMood(Lucide.Trash2, 'trash')
export const Trash2Icon = Trash2
export const BarChart3 = makeLucideMood(Lucide.BarChart3, 'chart')
export const ChartNoAxesColumn = makeLucideMood(Lucide.ChartNoAxesColumn, 'chart-no-axes')
export const Bell = makeLucideMood(Lucide.Bell, 'bell')
export const AudioLines = makeLucideMood(Lucide.AudioLines, 'audio-lines')
export const Hand = makeLucideMood(Lucide.Hand, 'hand')
export const Moon = makeLucideMood(Lucide.Moon, 'moon')
export const Sun = makeLucideMood(Lucide.Sun, 'sun')
export const Coffee = makeLucideMood(Lucide.Coffee, 'coffee')
export const Palette = makeLucideMood(Lucide.Palette, 'palette')
export const Save = makeLucideMood(Lucide.Save, 'save')
export const Server = makeLucideMood(Lucide.Server, 'server')
export const TrendingUp = makeLucideMood(Lucide.TrendingUp, 'trending-up')
export const Volume2 = makeLucideMood(Lucide.Volume2, 'volume-on')
export const X = makeLucideMood(Lucide.X, 'close')
export const Scaling = makeLucideMood(Lucide.Scaling, 'maximize')
export const PlayIcon = makeLucideMood(Lucide.PlayIcon, 'play')
export const PlusIcon = makeLucideMood(Lucide.PlusIcon, 'plus')
export const Box = makeLucideMood(Lucide.Box, 'box')
export const Link2Icon = makeLucideMood(Lucide.Link2Icon, 'link')
export const UnlinkIcon = makeLucideMood(Lucide.UnlinkIcon, 'unlink')
export const Scale = makeLucideMood(Lucide.Scale, 'scale')
export const Brain = makeLucideMood(Lucide.Brain, 'brain')
export const ChevronRightIcon = ChevronRight
export const MailIcon = Mail
