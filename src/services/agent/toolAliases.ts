/**
 * v1.24.3（tool unification · توحيد الأدوات بلا تضارب）: طبقة المرادفات الكنونية.
 *
 * كل النماذج (لا MiMo وحدها) تخترع أسماء أدوات عامة شائعة — list_directory /
 * read_file / save_file / run_python… — والمسجل يستخدم أسماء خاصة
 * (list_project_files / read_project_file / write_file / python_run…).
 * المعالجة القديمة ترفض الاسم المخترع بجولة كاملة («Unknown tool») ويعيد
 * النموذج المحاولة — أحيانًا تصل أصلًا كما في لقطة الإنتاج (list_directory).
 * الجذر: خريطة مرادفات واحدة تُحل قبل كل نقطة فحص (isKnownTool / specSchema /
 * executeAgentTool) — الاسم الشائع المخترع ينفّذ فورًا الأداة الكنونية الصحيحة.
 * لا تضارب بالبناء: كل مفتاح هنا مُتحقَّق منه بفحص وحدات أنه ليس اسم أداة حقيقية
 * ولا اسم مرادف آخر، والأسماء الكنونية تمر كما هي دون أي تحويل.
 */

/** المرادف → الاسم الكنوني الحقيقي في المسجل */
export const TOOL_ALIASES: Readonly<Record<string, string>> = {
  // استعراض الملفات
  list_directory: 'list_project_files',
  list_dir: 'list_project_files',
  list_files: 'list_project_files',
  list_workspace_files: 'list_project_files',
  ls: 'list_project_files',
  dir: 'list_project_files',
  glob_files: 'list_project_files',
  // قراءة الملفات
  read_file: 'read_project_file',
  open_file: 'read_project_file',
  cat: 'read_project_file',
  view_file: 'read_project_file',
  // كتابة الملفات
  save_file: 'write_file',
  create_file: 'write_file',
  new_file: 'write_file',
  // تعديل/ترقيع
  replace_in_file: 'edit_file',
  patch_file: 'edit_file',
  string_replace: 'edit_file',
  // نظام الملفات
  mkdir: 'create_directory',
  make_directory: 'create_directory',
  remove_file: 'delete_file',
  rm: 'delete_file',
  mv: 'move_file',
  rename_file: 'move_file',
  cp: 'copy_file',
  duplicate_file: 'copy_file',
  stat_file: 'file_metadata',
  file_info: 'file_metadata',
  // البحث
  grep_files: 'search_files',
  find_in_files: 'search_files',
  grep: 'search_files',
  // التنفيذ
  run_python: 'python_run',
  execute_python: 'python_run',
  run_javascript: 'run_js',
  execute_js: 'run_js',
  node_run: 'run_js',
  test_run: 'run_tests',
  // الشبكة
  fetch_url: 'read_link',
  curl_url: 'read_link',
  http_request: 'api_request',
  search_web: 'web_search',
  // السياق والذاكرة
  remember: 'memory_save',
  recall: 'memory_search',
  inspect_zip: 'zip_inspect',
}

/**
 * الحل الكنوني لاسم أداة: الاسم الحقيقي يمر كما هو (لا يُلمس)، المرادف المعروف
 * يتحول إلى الكنوني، وما عدا ذلك يُعاد كما ورد ليقرر الفاحص الأصلي.
 */
export const resolveToolName = (name: string): string => {
  const trimmed = name.trim()
  return TOOL_ALIASES[trimmed] ?? trimmed
}
