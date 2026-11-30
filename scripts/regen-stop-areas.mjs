// Script one-shot : récupère tous les stop_areas de l'API SNCF et
// régénère src/transformData.jsx avec les nouveaux IDs.
// Usage : node scripts/regen-stop-areas.mjs [--check]
//   --check : ne fait que le matching, n'écrit rien
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, '..')
const CHECK_ONLY = process.argv.includes('--check')
const CACHE = join(__dirname, 'stop-areas-cache.json')

// Charge la clé depuis .env sans dépendance externe
const env = readFileSync(join(root, '.env'), 'utf8')
const apiKey = env.match(/VITE_API_KEY\s*=\s*(.+)/)?.[1]?.trim()
if (!apiKey) {
  console.error('VITE_API_KEY introuvable dans .env')
  process.exit(1)
}
const headers = { Authorization: apiKey }

// 1. Récupère tous les stop_areas (cache local pour éviter de re-télécharger)
async function fetchAllStopAreas() {
  if (existsSync(CACHE)) {
    console.log('Cache stop-areas trouvé, réutilisation')
    return JSON.parse(readFileSync(CACHE, 'utf8'))
  }
  const all = []
  let startPage = 0
  for (;;) {
    const url = `https://api.sncf.com/v1/coverage/sncf/stop_areas?count=1000&start_page=${startPage}`
    const res = await fetch(url, { headers })
    if (!res.ok) throw new Error(`stop_areas page ${startPage}: HTTP ${res.status}`)
    const json = await res.json()
    all.push(...json.stop_areas)
    const { items_on_page, items_per_page, total_result } = json.pagination
    console.log(`page ${startPage}: +${items_on_page} (total ${all.length}/${total_result})`)
    if (items_on_page < items_per_page || all.length >= total_result) break
    startPage += 1
    await new Promise((r) => setTimeout(r, 300))
  }
  writeFileSync(CACHE, JSON.stringify(all), 'utf8')
  return all
}

// 2. Normalise un nom pour le matching (accents, casse, espaces, St-/Saint-)
const normalize = (s) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\bste\b/g, 'sainte')
    .replace(/\bst\b/g, 'saint')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

// Extrait la commune du label "Nom (Commune)" ou des admin regions
function communeOf(sa) {
  const m = sa.label?.match(/\(([^)]+)\)\s*$/)
  if (m) return normalize(m[1])
  const region = sa.administrative_regions?.find((r) => r.level === 8)
  return region ? normalize(region.name) : ''
}

// 3. Parse traindata depuis transformData.jsx existant
function parseTraindata() {
  const src = readFileSync(join(root, 'src/transformData.jsx'), 'utf8')
  const match = src.match(/const traindata = (\[[\s\S]*?\]);/)
  if (!match) throw new Error('traindata introuvable dans transformData.jsx')
  return new Function(`return ${match[1]}`)()
}

// Score de similarité simple entre deux noms normalisés
function similarity(a, b) {
  if (a === b) return 1
  if (a.startsWith(b) || b.startsWith(a)) return 0.8
  const aWords = new Set(a.split(' '))
  const bWords = new Set(b.split(' '))
  const inter = [...aWords].filter((w) => bWords.has(w)).length
  return inter / Math.max(aWords.size, bWords.size)
}

// 4. Match un item traindata vers un stop_area
function findStopArea(item, byName, byCommune) {
  const key = normalize(item.libelle)
  const commune = normalize(item.commune)

  // Stratégie 1 : nom exact
  const exact = byName.get(key)
  if (exact?.length) {
    if (exact.length === 1) return exact[0]
    const byCom = exact.filter((c) => communeOf(c) === commune)
    if (byCom.length) return byCom[0]
    return exact[0]
  }

  // Stratégie 2 : matching par commune puis similarité de nom
  const inCommune = byCommune.get(commune) || []
  if (inCommune.length) {
    let best = null
    let bestScore = 0
    for (const sa of inCommune) {
      const score = similarity(key, normalize(sa.name))
      if (score > bestScore) {
        bestScore = score
        best = sa
      }
    }
    if (best && bestScore >= 0.5) return best
  }

  // Stratégie 3 : similarité globale (nom contenu dans un autre nom, ex. Ambérieu ⊂ Ambérieu-en-Bugey)
  let best = null
  let bestScore = 0
  for (const [name, candidates] of byName) {
    if (name.includes(key) || key.includes(name)) {
      const score = similarity(key, name)
      if (score > bestScore) {
        bestScore = score
        best = candidates[0]
      }
    }
  }
  if (best && bestScore >= 0.5) return best

  return null
}

// 5. Génère le nouveau fichier
function renderFile(traindata) {
  const body = traindata
    .map(
      (item) => `        {
            "libelle": ${JSON.stringify(item.libelle)},
            "stop_area": ${JSON.stringify(item.stop_area_id)},
            "commune": ${JSON.stringify(item.commune)},
            "departements": ${JSON.stringify(item.departements)}
        }`
    )
    .join(',\n')

  const transformFn = `
    const transformData = (traindata) => {
        const result = {};

        traindata.forEach(item => {
          const commune = item.commune.toLowerCase();
          if (!result[commune]) {
            result[commune] = {};
          }
          result[commune][item.libelle] = item.stop_area;
        });

          // Convertir l'objet en tableau de paires clé-valeur pour le tri
  const sortedEntries = Object.entries(result).sort(([keyA], [keyB]) => keyA.localeCompare(keyB));

  // Reconvertir le tableau trié en objet
  const sortedResult = Object.fromEntries(sortedEntries);

  return sortedResult;
      };

      const transformedData = transformData(traindata);

      export default transformedData;
`
  return `    const traindata = [\n${body}\n    ];\n${transformFn}`
}

// --- Main ---
const stopAreas = await fetchAllStopAreas()
console.log(`\n${stopAreas.length} stop_areas récupérés`)

// Index par nom normalisé → liste de candidats
const byName = new Map()
for (const sa of stopAreas) {
  const key = normalize(sa.name)
  if (!byName.has(key)) byName.set(key, [])
  byName.get(key).push(sa)
}
console.log(`${byName.size} noms uniques`)

// Index secondaire par commune (via le label "Nom (Commune)")
const byCommune = new Map()
for (const sa of stopAreas) {
  const c = communeOf(sa)
  if (!c) continue
  if (!byCommune.has(c)) byCommune.set(c, [])
  byCommune.get(c).push(sa)
}
console.log(`${byCommune.size} communes indexées`)

const traindata = parseTraindata()
console.log(`${traindata.length} gares dans traindata`)

let matched = 0
const unmatched = []
const matchedItems = []
for (const item of traindata) {
  const sa = findStopArea(item, byName, byCommune)
  if (sa) {
    item.stop_area_id = sa.id
    matchedItems.push(item)
    matched++
  } else {
    unmatched.push(`${item.libelle} (${item.commune})`)
  }
}

console.log(`\nMatchés : ${matched}/${traindata.length}`)
if (unmatched.length) {
  console.log(`Non matchés (${unmatched.length}) :`)
  unmatched.slice(0, 80).forEach((u) => console.log('  -', u))
  if (unmatched.length > 80) console.log(`  ... et ${unmatched.length - 80} autres`)
}

if (unmatched.length) {
  writeFileSync(join(__dirname, 'unmatched-gares.txt'), unmatched.join('\n'), 'utf8')
  console.log(`  (liste complète écrite dans scripts/unmatched-gares.txt)`)
}

if (CHECK_ONLY) {
  console.log('\n--check : aucune écriture')
  process.exit(0)
}

const out = renderFile(matchedItems)
writeFileSync(join(root, 'src/transformData.jsx'), out, 'utf8')
console.log('\nsrc/transformData.jsx régénéré')
