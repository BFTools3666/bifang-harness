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

function backendFields({ preferWorkspaceGo }, active, workspaceBackend) {
  const hasBatchGo = active.has(goAdapter);
  const hasExistingGo = Boolean(workspaceBackend?.hasServer) && !hasBatchGo;
  const withGo = hasBatchGo || hasExistingGo;
  const configuredUrls = workspaceBackend?.baseUrls ?? {};
  const configuredStages = Object.keys(configuredUrls);
  const inheritedDevUrl = configuredUrls.dev;
  const existing = { answers: { serverMode: ['existing'] } };
  const modeOptions = hasBatchGo
    ? backendModes
    : hasExistingGo
      ? [...backendModes.slice(0, 2), { value: 'create', label: '接入当前 Workspace 的 Go 后端（' + workspaceBackend.member + '）' }]
      : backendModes.slice(0, 2);
  const inheritedNote = configuredStages.length
    ? '当前 Workspace 已配置 ' + configuredStages.join('、') + ' 阶段服务地址，接入后默认直接沿用，不再重复询问，除非用户要求更换。'
    : '同一 Workspace 的服务地址（dev/test/beta/release）只需配置一次，其他端默认沿用，除非用户要求更换。';
  return [
    { id: 'serverMode', label: '这个成员现在要接入后端吗？', type: 'choice', required: true,
      default: withGo && preferWorkspaceGo ? 'create' : 'none', options: modeOptions,
      help: '选择暂不接入时跳过地址；' +
        (withGo ? '接入同 Workspace Go 后端时开发地址默认使用 ' + (inheritedDevUrl ?? goAddress) + '，无需询问；' : '') +
        inheritedNote + '未配置的 test、beta、release 地址留待后续发布时统一配置一次。' },
    inheritedDevUrl
      ? { id: 'devBaseUrl', label: '开发 API 地址', type: 'string', when: existing, default: inheritedDevUrl, inherited: true,
        help: '已默认沿用当前 Workspace 配置的开发 API 地址（' + inheritedDevUrl + '），无需再次询问；仅在用户明确要求更换时覆盖。' }
      : { id: 'devBaseUrl', label: '开发 API 地址', type: 'string', when: existing, requiredWhen: [existing],
        help: '填写已有后端可访问的无凭据、无查询参数 HTTP(S) 地址；同一 Workspace 只需配置一次，其他端默认沿用，除非用户要求更换。test、beta、release 地址留待后续发布时统一配置一次。' },
  ];
}

export function describeAdapterCreationForm(step, active, workspaceBackend) {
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
      ...(backend ? backendFields(backend, active, workspaceBackend) : []),
    ],
  };
}
