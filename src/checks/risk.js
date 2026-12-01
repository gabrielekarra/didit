import { isSourceFile, isTestFile } from '../diff.js';

const KINDS = [
  {
    kind: 'migration',
    patterns: [/(^|\/)(migrations?|migrate|alembic|flyway|liquibase|db\/changelog)\//i, /(^|\/)V\d+(_\d+)*__[^/]*\.sql$/, /\.sql$/i],
  },
  {
    kind: 'contract',
    patterns: [/(openapi|swagger)[^/]*\.(ya?ml|json)$/i, /\.proto$/, /\.graphqls?$/, /(^|\/)schema\.(graphql|prisma)$/, /\.avsc$/, /\.prisma$/, /(^|\/)(api|contracts?)\/.*\.(ya?ml|json)$/i],
  },
  {
    kind: 'infra',
    patterns: [
      /(^|\/)Dockerfile[^/]*$/,
      /docker-compose[^/]*\.ya?ml$/,
      /\.tf(vars)?$/,
      /(^|\/)(k8s|kubernetes|helm|charts|deploy|deployment|infra|terraform|ansible)\//i,
      /(^|\/)\.github\/workflows\//,
      /(^|\/)\.gitlab-ci\.yml$/,
      /(^|\/)Jenkinsfile$/,
      /(^|\/)\.env(\.[\w-]+)?$/,
      /(^|\/)(nginx|httpd|apache2?)\.conf$/,
    ],
  },
  {
    kind: 'sensitive',
    patterns: [/(^|\/|[_.-])(auth|login|password|passwd|token|secret|crypto|permission|acl|session|oauth|jwt|payment|billing)([_.\/-]|s?\.)/i],
  },
];

/** Which risky areas the change touches. The risk reviewer only runs when this is not empty. */
export function riskAreas(files) {
  const areas = [];
  for (const { kind, patterns } of KINDS) {
    const hit = files.filter((f) => patterns.some((re) => re.test(f.path)) && !(kind === 'sensitive' && isTestFile(f.path)));
    if (hit.length) areas.push({ kind, files: hit.map((f) => f.path) });
  }
  const deleted = files.filter((f) => f.status === 'deleted' && isSourceFile(f.path));
  if (deleted.length) areas.push({ kind: 'deletion', files: deleted.map((f) => f.path) });
  return areas;
}
