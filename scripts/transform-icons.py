#!/usr/bin/env python3
"""Transform src/components/base/icons.tsx so every exported icon becomes
mood-aware: stable body is kept as Stable_<Name>, and the export is rebuilt
via makeMoodIcon/makeMoodPropsIcon with its Freehand Duotone counterpart."""
import re

PATH = 'src/components/base/icons.tsx'
src = open(PATH).read()

# name -> (duotone_name, forced_size or None to read from svg width)
MAPPING = {
    'IconCheckOutline16': ('check', None),
    'IconChevronDownOutline14': ('chevron-down', None),
    'IconCloseFill14': ('close', None),
    'IconCloseOutline16': ('close', None),
    'IconCopyOutline16': ('copy', None),
    'IconDarkOutline16': ('moon', None),
    'IconDataOutline16': ('database', None),
    'IconUploadOutline14': ('upload', None),
    'IconDownloadOutline16': ('download', None),
    'IconEditOutline16': ('edit', None),
    'IconEllipsisOutline16': ('ellipsis', None),
    'IconFollowsystemOutline16': ('monitor', None),
    'IconLightOutline16': ('sun', None),
    'IconLinkOutline14': ('link', None),
    'IconMenuOutline20': ('menu', None),
    'IconNewChatOutline20': ('message-circle', None),
    'IconPanelLeftOutline16': ('panel-left', None),
    'IconPaperclipOutline16': ('paperclip', None),
    'IconRefreshOutline16': ('refresh', None),
    'IconSendOutline16': ('send', None),
    'IconSettingsOutline16': ('settings', None),
    'IconStopFill16': ('stop', None),
    'IconThinkOutline16': ('brain', None),
    'IconTrashOutline16': ('trash', None),
    'IconWarningOutline16': ('warning', None),
    'IconLinkOutline16': ('link', None),
    'IconRightUpOutline14': ('arrow-up-right', None),
    'IconSearchOutline16': ('search', None),
    'MessageCircleIcon': ('message-circle', 16),
    'FlaskConicalIcon': ('flask', 16),
    'IconMicOutline16': ('mic', None),
    'IconMicFill16': ('mic-fill', None),
    'IconPlayMediaOutline16': ('play', None),
    'IconPhotoErrorFill20': ('image-off', None),
    'IconToastError16': ('circle-x', None),
    'IconBellOutline16': ('bell', None),
    'IconPaletteOutline16': ('palette', None),
    'IconChartOutline16': ('chart', None),
    'IconServerOutline16': ('server', None),
    'IconModelOutline16': ('select-list', None),
    'IconPlusOutline16': ('plus', None),
    'IconSparkOutline16': ('sparkles', None),
    'IconFontOutline16': ('font', None),
    'IconUserOutline16': ('user', None),
    'IconCameraOutline16': ('camera', None),
    'IconBookOutline16': ('book-open', None),
    'IconTerminalOutline16': ('terminal', None),
    'IconThumbUpOutline16': ('thumb-up', None),
    'IconThumbDownOutline16': ('thumb-down', None),
    'IconBoltFill16': ('bolt', None),
    'IconImageOutline16': ('image', None),
    'IconCodeOutline16': ('code', None),
    'IconEyeOutline16': ('eye', None),
    'IconAutoSparkles16': ('sparkles', None),
    'IconFeatherOutline16': ('feather', None),
    'IconFlameOutline16': ('flame', None),
    'IconSelectListOutline16': ('select-list', None),
    'IconBrain': ('brain', 24),
    'IconAtom': ('atom', 24),
    'IconHammer': ('hammer', 24),
    'IconVolumeOn': ('volume-on', 24),
    'IconVolumeOff': ('volume-off', 24),
}

# Find every exported icon block: export const NAME = (SIGNATURE?) => ( ... )
pattern = re.compile(
    r'export const (\w+) = \(([^)]*)\) => \(',
)
results = []
for m in pattern.finditer(src):
    name = m.group(1)
    signature = m.group(2).strip()
    if name not in MAPPING:
        continue
    results.append((m.start(), name, signature))

print(f'Found {len(results)} icon exports: {[r[1] for r in results]}')

missing = set(MAPPING) - {r[1] for r in results}
if missing:
    print('MISSING from file:', missing)
    raise SystemExit(1)

# Process from the end so offsets stay valid
for start, name, signature in reversed(results):
    # find the full block: from `export const NAME = (` to the matching `)\n` at column 0
    # The block ends with a line that is exactly ')' possibly followed by '\n'
    end = src.index('\n)\n', start)
    end += len('\n)\n')
    block = src[start:end]
    duotone_name, forced_size = MAPPING[name]
    # read svg width from block (first width={N})
    wm = re.search(r'width=\{(\d+)\}', block)
    size = forced_size or (int(wm.group(1)) if wm else 16)
    stable_name = f'Stable_{name}'
    # de-export and rename
    inner = block.replace(f'export const {name} =', f'const {stable_name} =', 1)
    takes_props = 'props' in signature
    if takes_props:
        wrap = (
            f'export const {name} = makeMoodPropsIcon({stable_name}, {duotone_name!r}, {size})\n'
        )
    else:
        wrap = (
            f'export const {name} = makeMoodIcon({stable_name}, {duotone_name!r}, {size})\n'
        )
    src = src[:start] + inner + wrap + src[end:]

# Prepend the import after the first import line
import_line = "import { makeMoodIcon, makeMoodPropsIcon } from './iconMood.js'\n"
first_import_end = src.index('\n') + 1
src = src[:first_import_end] + import_line + src[first_import_end:]

open(PATH, 'w').write(src)
print('icons.tsx transformed OK')
