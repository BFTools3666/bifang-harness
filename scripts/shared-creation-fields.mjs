const goAdapter = 'go-server.adapter';
const goAddress = 'http://127.0.0.1:8080';
const browserAdapters = new Set(['react-web.adapter', 'plasmo-extension.adapter']);
const legacyClients = new Set([...browserAdapters, 'nsh.adapter', 'tauri.adapter']);

export const backendFieldIds = ['serverMode', 'devBaseUrl', 'testBaseUrl', 'betaBaseUrl', 'releaseBaseUrl'];

function legacyGoField(step) {
  return step.creationForm?.fields.find(field => field.id === 'serverMode' && field.options?.some(option =>
    option.value === 'create' && option.when?.capabilities.includes(goAdapter)));
}

export function acceptsWorkspaceGo(step) {
  return Boolean(step.creationForm?.sharedFields?.backend || legacyGoField(step));
}

function legacySharedFields(step) {
  if (!legacyClients.has(step.id)) return {};
  const { fields, targetPlatforms } = step.creationForm;
  const mode = legacyGoField(step);
  const sidebar = fields.find(field => field.id === 'sidebarMode');
  const platforms = targetPlatforms.options.map(option => option.value);
  return {
    ...(mode ? { backend: {
      stageAddresses: fields.some(field => field.id === 'releaseBaseUrl'),
      preferWorkspaceGo: browserAdapters.has(step.id),
      requireDevelopmentAddressFor: step.id === 'nsh.adapter' ? platforms.filter(platform => ['android', 'ios'].includes(platform)) : [],
    } } : {}),
    ...(sidebar ? { sidebarMode: sidebar.when ? { when: sidebar.when } : {} } : {}),
    ...(fields.some(field => field.id === 'primaryColor' && field.default === '#5B5BD6') ? { primaryColor: true } : {}),
  };
}

const backendModes = [
  { value: 'none', label: '暂不接入，可以以后添加' },
  { value: 'existing', label: '接入已有后端' },
  { value: 'create', label: '接入本次创建的 Go 后端', when: { capabilities: [goAdapter] } },
];

function backendFields({ preferWorkspaceGo }, active) {
  const withGo = active.has(goAdapter);
  const existing = { answers: { serverMode: ['existing'] } };
  return [
    { id: 'serverMode', label: '这个成员现在要接入后端吗？', type: 'choice', required: true,
      default: withGo && preferWorkspaceGo ? 'create' : 'none', options: withGo ? backendModes : backendModes.slice(0, 2),
      help: '选择暂不接入时跳过地址；' +
        (withGo ? '接入本次 Go 后端时开发地址直接使用 ' + goAddress + '，无需询问；' : '') +
        'test、beta、release 地址留待后续发布时补全。已登记或外部的服务按已有后端接入。' },
    { id: 'devBaseUrl', label: '开发 API 地址', type: 'string', when: existing, requiredWhen: [existing],
      help: '填写已有后端可访问的无凭据、无查询参数 HTTP(S) 地址；test、beta、release 地址留待后续发布时补全。' },
  ];
}

export function describeAdapterCreationForm(step, active) {
  const { id, pack, title, source, creationForm } = step;
  if (!creationForm) return { capability: id, pack, title, source, fields: [] };
  const { sharedFields = legacySharedFields(step), targetPlatforms, fields, ...definition } = creationForm;
  const { backend, sidebarMode, primaryColor } = sharedFields;
  const sharedIds = new Set([
    ...(backend ? backendFieldIds : []), ...(sidebarMode ? ['sidebarMode'] : []), ...(primaryColor ? ['primaryColor'] : []),
  ]);
  const owned = fields.filter(field => !sharedIds.has(field.id) &&
    !(browserAdapters.has(id) && ['description', 'descriptionZh'].includes(field.id)))
    .map(field => field.id === 'serverMode' && field.type === 'choice' ? {
      ...field, options: field.options.filter(option => !option.when || option.when.capabilities.some(capability => active.has(capability))),
    } : field);
  return {
    capability: id, pack, ...definition, targetPlatforms: { ...targetPlatforms, label: '选择适用的目标平台' },
    fields: [...owned,
      ...(sidebarMode ? [{ id: 'sidebarMode', label: '桌面侧栏模式', type: 'choice', default: 'detailed',
        options: [{ value: 'compact', label: '精简' }, { value: 'detailed', label: '详细' }], ...sidebarMode }] : []),
      ...(primaryColor ? [{ id: 'primaryColor', label: '界面主色（#RRGGBB）', type: 'string', default: '#5B5BD6' }] : []),
      ...(backend ? backendFields(backend, active) : []),
    ],
  };
}
