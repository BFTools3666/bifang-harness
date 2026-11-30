export const backendFieldIds = ['serverMode', 'devBaseUrl', 'testBaseUrl', 'betaBaseUrl', 'releaseBaseUrl'];
export const defaultBackendDevUrl = 'http://127.0.0.1:8080';

export function acceptsWorkspaceBackend(step) {
  return Boolean(step.creationForm?.sharedFields?.backend);
}

export function isBackendAdapter(step) {
  return step?.workspaceRole === 'backend';
}

// 未显式选择 serverMode 时：同 Workspace 有后端且端声明 preferWorkspaceBackend 则默认接入，否则不接入。
export function effectiveServerMode(adapter, option, hasServer) {
  return option?.serverMode ??
    (hasServer && adapter.creationForm?.sharedFields?.backend?.preferWorkspaceBackend ? 'create' : 'none');
}

export function workspaceBackendClients(adapters, optionsFor, hasServer) {
  return adapters.filter(adapter => acceptsWorkspaceBackend(adapter) &&
    effectiveServerMode(adapter, optionsFor(adapter), hasServer) === 'create');
}

const notConnected = { value: 'none', label: '暂不接入，可以以后添加' };
const existingService = { value: 'existing', label: '接入已有后端' };

function backendFields({ preferWorkspaceBackend }, batchBackend, workspaceBackend) {
  const existingMember = !batchBackend && workspaceBackend?.hasServer ? workspaceBackend.member : undefined;
  const withBackend = Boolean(batchBackend || existingMember);
  const configuredUrls = workspaceBackend?.baseUrls ?? {};
  const configuredStages = Object.keys(configuredUrls);
  const inheritedDevUrl = configuredUrls.dev;
  const existing = { answers: { serverMode: ['existing'] } };
  const modeOptions = [notConnected, existingService,
    ...(batchBackend ? [{ value: 'create', label: '接入本次创建的后端（' + batchBackend.title + '）' }] : []),
    ...(existingMember ? [{ value: 'create', label: '接入当前 Workspace 的后端（' + existingMember + '）' }] : [])];
  const inheritedNote = configuredStages.length
    ? '当前 Workspace 已配置 ' + configuredStages.join('、') + ' 阶段服务地址，接入后默认直接沿用，不再重复询问，除非用户要求更换。'
    : '同一 Workspace 的服务地址（dev/test/beta/release）只需配置一次，其他端默认沿用，除非用户要求更换。';
  return [
    { id: 'serverMode', label: '这个成员现在要接入后端吗？', type: 'choice', required: true,
      default: withBackend && preferWorkspaceBackend ? 'create' : 'none', options: modeOptions,
      help: '选择暂不接入时跳过地址；' +
        (withBackend ? '接入同 Workspace 后端时开发地址默认使用 ' + (inheritedDevUrl ?? defaultBackendDevUrl) + '，无需询问；' : '') +
        inheritedNote + '未配置的 test、beta、release 地址留待后续发布时统一配置一次。' },
    inheritedDevUrl
      ? { id: 'devBaseUrl', label: '开发 API 地址', type: 'string', when: existing, default: inheritedDevUrl, inherited: true,
        help: '已默认沿用当前 Workspace 配置的开发 API 地址（' + inheritedDevUrl + '），无需再次询问；仅在用户明确要求更换时覆盖。' }
      : { id: 'devBaseUrl', label: '开发 API 地址', type: 'string', when: existing, requiredWhen: [existing],
        help: '填写已有后端可访问的无凭据、无查询参数 HTTP(S) 地址；同一 Workspace 只需配置一次，其他端默认沿用，除非用户要求更换。test、beta、release 地址留待后续发布时统一配置一次。' },
  ];
}

/** 合成单个端的详细表单：端侧字段来自 creation-form.json，共用字段由 Harness 统一生成。 */
export function describeAdapterCreationForm(step, { batchBackend, workspaceBackend } = {}) {
  const { id, pack, title, source, creationForm } = step;
  if (!creationForm) return { capability: id, pack, title, source, fields: [] };
  const { sharedFields = {}, targetPlatforms, fields, requirePlatformsFor, ...definition } = creationForm;
  const { backend, sidebarMode, primaryColor } = sharedFields;
  return {
    capability: id, pack, ...definition, targetPlatforms: { ...targetPlatforms, label: '选择适用的目标平台' },
    fields: [...fields,
      ...(sidebarMode ? [{ id: 'sidebarMode', label: '桌面侧栏模式', type: 'choice', default: 'detailed',
        options: [{ value: 'compact', label: '精简' }, { value: 'detailed', label: '详细' }], ...sidebarMode }] : []),
      ...(primaryColor ? [{ id: 'primaryColor', label: '界面主色（#RRGGBB）', type: 'string', default: '#5B5BD6' }] : []),
      ...(backend ? backendFields(backend, batchBackend, workspaceBackend) : []),
    ],
  };
}
