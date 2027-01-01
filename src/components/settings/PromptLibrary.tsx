import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react'
import clsx from 'clsx'
import { Button } from '../base/Button.js'
import { Segmented } from '../base/Segmented.js'
import { IconCloseOutline16, IconPlusOutline16, IconSearchOutline16 } from '../base/icons.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { useChatStore } from '../../services/chat/store/index.js'
import { setDraftText } from '../../services/chat/drafts.js'
import {
  PROMPT_CONTENT_MAX,
  PROMPT_NAME_MAX,
  addPrompt,
  filterPrompts,
  removePrompt,
  updatePrompt,
  usePrompts,
  type PromptItem,
} from '../../services/prompts/store.js'
import { showToast } from '../base/toastState.js'
import { closeSettings } from './settingsDialogState.js'
import styles from './PromptLibrary.module.css'

/**
 * v3.9 — Prompt Library (Settings → Prompts). The prompt store had no UI for
 * creating, editing or deleting a prompt: the ⌘K palette could only insert one.
 * This section is the CRUD surface over `services/prompts/store`: a searchable
 * list, one shared form for "new" and inline "edit", and a two-step delete.
 */

type PromptFilter = 'all' | 'mine' | 'builtIn'

type FormValues = { name: string; content: string }

type FormErrors = { name?: TranslationKey; content?: TranslationKey }

const EMPTY_FORM: FormValues = { name: '', content: '' }

/** A delete confirmation that is not completed folds back after this long. */
const DELETE_ARMED_MS = 6000

/** Same rules the store applies (trimmed-empty rejected, length capped), checked before it is called. */
const validate = ({ name, content }: FormValues): FormErrors => {
  const errors: FormErrors = {}
  if (!name.trim()) {
    errors.name = 'promptsNameEmpty'
  } else if (name.length > PROMPT_NAME_MAX) {
    errors.name = 'promptsNameTooLong'
  }
  if (!content.trim()) {
    errors.content = 'promptsContentEmpty'
  } else if (content.length > PROMPT_CONTENT_MAX) {
    errors.content = 'promptsContentTooLong'
  }
  return errors
}

const previewOf = (content: string) => content.replace(/\s+/g, ' ').trim()

const createdDate = (at: number) =>
  new Date(at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

/** The one form used for both "New prompt" and the inline edit of a row. */
const PromptForm = ({
  title,
  initial,
  onSubmit,
  onCancel,
}: {
  title: string
  initial: FormValues
  onSubmit: (values: FormValues) => void
  onCancel: () => void
}) => {
  const t = useTranslate()
  const id = useId()
  const [name, setName] = useState(initial.name)
  const [content, setContent] = useState(initial.content)
  const [submitted, setSubmitted] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const contentRef = useRef<HTMLTextAreaElement>(null)

  const errors = validate({ name, content })
  // Crossing a limit is wrong the moment it happens, so that error shows at once;
  // the "empty" errors wait for a Save so the form does not nag on the first keystroke.
  const nameError =
    submitted || name.length > PROMPT_NAME_MAX ? (errors.name ?? null) : null
  const contentError =
    submitted || content.length > PROMPT_CONTENT_MAX ? (errors.content ?? null) : null

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSubmitted(true)
    const current = validate({ name, content })
    if (current.name) {
      nameRef.current?.focus()
      return
    }
    if (current.content) {
      contentRef.current?.focus()
      return
    }
    onSubmit({ name, content })
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    }
  }

  return (
    <form
      className={styles.form}
      onSubmit={handleSubmit}
      onKeyDown={handleKeyDown}
      aria-label={title}
      noValidate
    >
      <div className={styles.field}>
        <label className={styles.fieldLabel} htmlFor={`${id}-name`}>
          {t('promptsNameLabel')}
        </label>
        <div className={styles.fieldControl}>
          <input
            ref={nameRef}
            id={`${id}-name`}
            type="text"
            className={styles.input}
            placeholder={t('promptsNamePlaceholder')}
            value={name}
            autoFocus
            aria-invalid={nameError !== null}
            aria-describedby={nameError ? `${id}-name-error` : `${id}-name-count`}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                contentRef.current?.focus()
              }
            }}
          />
          <span
            id={`${id}-name-count`}
            className={clsx(styles.count, name.length > PROMPT_NAME_MAX && styles.countOver)}
          >
            {name.length}/{PROMPT_NAME_MAX}
          </span>
        </div>
        {nameError ? (
          <p id={`${id}-name-error`} className={styles.fieldError} role="alert">
            {t(nameError, { max: PROMPT_NAME_MAX })}
          </p>
        ) : null}
      </div>

      <div className={styles.field}>
        <label className={styles.fieldLabel} htmlFor={`${id}-content`}>
          {t('promptsContentLabel')}
        </label>
        <div className={styles.fieldControl}>
          <textarea
            ref={contentRef}
            id={`${id}-content`}
            className={styles.textarea}
            placeholder={t('promptsContentPlaceholder')}
            value={content}
            rows={4}
            aria-invalid={contentError !== null}
            aria-describedby={contentError ? `${id}-content-error` : `${id}-content-count`}
            onChange={(event) => setContent(event.target.value)}
          />
          <span
            id={`${id}-content-count`}
            className={clsx(styles.count, content.length > PROMPT_CONTENT_MAX && styles.countOver)}
          >
            {content.length}/{PROMPT_CONTENT_MAX}
          </span>
        </div>
        {contentError ? (
          <p id={`${id}-content-error`} className={styles.fieldError} role="alert">
            {t(contentError, { max: PROMPT_CONTENT_MAX })}
          </p>
        ) : null}
      </div>

      <div className={styles.formActions}>
        <Button type="submit" variant="primary" size="m">
          {t('promptsSave')}
        </Button>
        <Button variant="text" size="m" onClick={onCancel}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  )
}

export const PromptLibrary = () => {
  const t = useTranslate()
  const items = usePrompts((state) => state.items)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<PromptFilter>('all')
  const [creating, setCreating] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [armedDeleteId, setArmedDeleteId] = useState<string | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const newButtonRef = useRef<HTMLSpanElement>(null)
  // Where keyboard focus should land once a form closes (the control that opened
  // it is re-rendered meanwhile, so it is looked up after the commit).
  const pendingFocus = useRef<{ kind: 'new' } | { kind: 'edit'; id: string } | null>(null)

  const visible = useMemo(
    () =>
      filterPrompts(
        filter === 'all'
          ? items
          : items.filter((item) => (filter === 'mine' ? !item.builtIn : item.builtIn)),
        query
      ),
    [items, filter, query]
  )

  // The confirm state only exists while its row is on screen.
  const armedId =
    armedDeleteId !== null && visible.some((item) => item.id === armedDeleteId) ? armedDeleteId : null

  useEffect(() => {
    if (armedDeleteId === null) {
      return
    }
    const timer = window.setTimeout(() => setArmedDeleteId(null), DELETE_ARMED_MS)
    return () => window.clearTimeout(timer)
  }, [armedDeleteId])

  useEffect(() => {
    const target = pendingFocus.current
    if (!target) {
      return
    }
    pendingFocus.current = null
    if (target.kind === 'new') {
      newButtonRef.current?.querySelector('button')?.focus()
    } else {
      listRef.current
        ?.querySelector<HTMLButtonElement>(`[data-prompt-edit="${target.id}"]`)
        ?.focus()
    }
  })

  const closeForm = () => {
    pendingFocus.current = editingId ? { kind: 'edit', id: editingId } : { kind: 'new' }
    setCreating(false)
    setEditingId(null)
  }

  const openCreate = () => {
    setEditingId(null)
    setArmedDeleteId(null)
    setCreating(true)
  }

  const openEdit = (item: PromptItem) => {
    setCreating(false)
    setArmedDeleteId(null)
    setEditingId(item.id)
  }

  const handleCreate = (values: FormValues) => {
    if (!addPrompt(values.name, values.content)) {
      return
    }
    // Show the result: a new prompt sits at the top of the unfiltered list.
    setFilter('all')
    setQuery('')
    closeForm()
  }

  const handleUpdate = (id: string, values: FormValues) => {
    if (updatePrompt(id, values.name, values.content)) {
      closeForm()
    }
  }

  const handleDelete = (id: string) => {
    removePrompt(id)
    setArmedDeleteId(null)
    if (editingId === id) {
      setEditingId(null)
    }
    pendingFocus.current = { kind: 'new' }
  }

  const useInChat = (item: PromptItem) => {
    // Same path as the ⌘K palette action (`paletteInsertPrompt`): write the
    // prompt into the active draft and confirm with the shared toast. Settings
    // then closes so the composer with the inserted text is what the user sees.
    setDraftText(useChatStore.getState().activeId, item.content)
    showToast({ key: 'promptInsertedToast', params: { name: item.name } })
    closeSettings()
  }

  const handlePanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && armedDeleteId !== null) {
      setArmedDeleteId(null)
    }
  }

  const keyword = query.trim()
  const form = creating ? (
    <div className={clsx(styles.item, styles.formItem)}>
      <PromptForm
        key="new"
        title={t('promptsNewPrompt')}
        initial={EMPTY_FORM}
        onSubmit={handleCreate}
        onCancel={closeForm}
      />
    </div>
  ) : null

  return (
    <div className={styles.panel} onKeyDown={handlePanelKeyDown}>
      <div className={styles.header}>
        <div className={styles.headerText}>
          <div className={styles.title}>{t('promptsTitle')}</div>
          <div className={styles.description}>{t('promptsDescription')}</div>
        </div>
        <span ref={newButtonRef} className={styles.headerAction}>
          <Button
            variant={creating ? 'primary' : 'outlined'}
            size="m"
            aria-pressed={creating}
            onClick={() => (creating ? closeForm() : openCreate())}
          >
            <IconPlusOutline16 />
            {t('promptsNewPrompt')}
          </Button>
        </span>
      </div>

      <div className={styles.toolbar}>
        <div className={styles.searchBox}>
          <span className={styles.searchIcon} aria-hidden>
            <IconSearchOutline16 />
          </span>
          <input
            ref={searchRef}
            type="text"
            className={styles.searchInput}
            placeholder={t('promptsSearchPlaceholder')}
            aria-label={t('promptsSearchPlaceholder')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) {
                event.stopPropagation()
                setQuery('')
              }
            }}
          />
          {query ? (
            <button
              type="button"
              className={styles.searchClear}
              aria-label={t('promptsSearchClear')}
              onClick={() => {
                setQuery('')
                searchRef.current?.focus()
              }}
            >
              <IconCloseOutline16 />
            </button>
          ) : null}
        </div>
        <Segmented
          className={styles.filter}
          shape="pill"
          ariaLabel={t('promptsFilterLabel')}
          value={filter}
          options={[
            { value: 'all', label: t('promptsFilterAll') },
            { value: 'mine', label: t('promptsFilterMine') },
            { value: 'builtIn', label: t('promptsBuiltIn') },
          ]}
          onChange={setFilter}
        />
      </div>

      <div className={styles.card}>
        {form}
        {visible.length > 0 ? (
          <ul className={styles.list} aria-label={t('promptsTitle')} ref={listRef}>
            {visible.map((item) =>
              editingId === item.id ? (
                <li key={item.id} className={styles.item}>
                  <PromptForm
                    key={item.id}
                    title={t('promptsEditPrompt')}
                    initial={{ name: item.name, content: item.content }}
                    onSubmit={(values) => handleUpdate(item.id, values)}
                    onCancel={closeForm}
                  />
                </li>
              ) : (
                <li key={item.id} className={styles.item}>
                  <div className={styles.itemBody}>
                    <div className={styles.itemHead}>
                      <span className={styles.itemName}>{item.name}</span>
                      {item.builtIn ? <span className={styles.badge}>{t('promptsBuiltIn')}</span> : null}
                    </div>
                    <p className={styles.itemPreview}>{previewOf(item.content)}</p>
                    {item.builtIn || !item.createdAt ? null : (
                      <span className={styles.itemMeta}>
                        {t('promptsCreatedMeta', { date: createdDate(item.createdAt) })}
                      </span>
                    )}
                  </div>
                  <div className={styles.itemActions}>
                    {armedId === item.id ? (
                      <>
                        <span className={styles.deleteHint} role="alert">
                          {t('promptsDeleteHint')}
                        </span>
                        <Button variant="danger" size="s" onClick={() => handleDelete(item.id)}>
                          {t('delete')}
                        </Button>
                        <Button variant="text" size="s" autoFocus onClick={() => setArmedDeleteId(null)}>
                          {t('cancel')}
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button variant="outlined" size="s" onClick={() => useInChat(item)}>
                          {t('promptsUseInChat')}
                        </Button>
                        <Button
                          variant="text"
                          size="s"
                          data-prompt-edit={item.id}
                          onClick={() => openEdit(item)}
                        >
                          {t('promptsEdit')}
                        </Button>
                        {/* Built-in prompts cannot be removed (the store keeps them), so no delete is offered. */}
                        {item.builtIn ? null : (
                          <Button variant="text" size="s" onClick={() => setArmedDeleteId(item.id)}>
                            {t('delete')}
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                </li>
              )
            )}
          </ul>
        ) : (
          <div className={styles.empty}>
            <div className={styles.emptyTitle}>
              {keyword
                ? t('promptsNoMatch', { query: keyword })
                : filter === 'mine'
                  ? t('promptsEmptyMine')
                  : t('promptsEmpty')}
            </div>
            {keyword || creating ? null : (
              <Button variant="outlined" size="m" onClick={openCreate}>
                <IconPlusOutline16 />
                {t('promptsNewPrompt')}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
