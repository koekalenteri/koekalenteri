import { randomUUID } from 'crypto'
import { watch } from 'fs'
import fs from 'fs/promises'
import path from 'path'
import { generateLogGroups } from './lambdaLogGroups.mjs'

const inputPaths = [
  './template/main.yaml',
  './template/amplify.yaml',
  './template/api.yaml',
  './template/ws-api.yaml',
  './template/cognito.yaml',
  './template/rum.yaml',
  './template/alarm-topic.yaml',
  './template/buckets',
  './template/functions',
  './template/policies',
  './template/tables',
  './template/outputs.yaml',
]

const outputsFile = './template/outputs.yaml'
const outputFile = './dist/template.yaml'

const isYAML = (filename) => /\.(ya?ml)$/i.test(filename)

async function getYAMLFiles(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const files = []

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await getYAMLFiles(fullPath)))
    } else if (entry.isFile() && isYAML(entry.name)) {
      files.push(fullPath)
    }
  }

  return files
}

async function resolvePaths(paths) {
  const allFiles = []

  for (const inputPath of paths) {
    const stats = await fs.stat(inputPath)
    if (stats.isDirectory()) {
      const files = await getYAMLFiles(inputPath)
      allFiles.push(...files.sort())
    } else if (stats.isFile()) {
      allFiles.push(inputPath)
    }
  }

  return allFiles
}

async function concatYAML() {
  const files = await resolvePaths(inputPaths)

  let output = ''
  for (const file of files) {
    const content = await fs.readFile(file, 'utf8')
    output += `# --- ${path.relative('.', file)} ---\n` + content + '\n\n'
  }

  // Inserted here rather than appended: outputs.yaml opens an Outputs section, and a resource
  // written after that would land in it.
  const logGroups = generateLogGroups(output)
  const marker = `# --- ${path.relative('.', outputsFile)} ---\n`
  const generated = `# --- generated: log groups for the functions above ---\n${logGroups}\n`
  if (!output.includes(marker)) {
    throw new Error(`Cannot place the generated log groups: ${outputsFile} is not in the template`)
  }
  output = output.replace(marker, generated + marker)

  await fs.mkdir(path.dirname(outputFile), { recursive: true })
  // Renamed into place, so that nobody reads half a file. The name is each build's own: two test files
  // build at the same time, and so does watch mode when two template files are saved together.
  const temporaryFile = `${outputFile}.${randomUUID()}`
  await fs.writeFile(temporaryFile, output)
  await fs.rename(temporaryFile, outputFile)
  console.log(`✅ Concatenated ${files.length} files into ${outputFile}`)
}

async function watchTemplates() {
  // First build
  await concatYAML()

  console.log('👀 Watching template files for changes...')

  // Set of directories to watch
  const dirsToWatch = new Set()

  // Add all input paths and their parent directories
  for (const inputPath of inputPaths) {
    const stats = await fs.stat(inputPath)
    if (stats.isDirectory()) {
      dirsToWatch.add(inputPath)
      // Add all subdirectories
      const files = await getYAMLFiles(inputPath)
      for (const file of files) {
        dirsToWatch.add(path.dirname(file))
      }
    } else {
      dirsToWatch.add(path.dirname(inputPath))
    }
  }

  // Watch each directory
  for (const dir of dirsToWatch) {
    watch(dir, { recursive: false }, async (eventType, filename) => {
      if (filename && isYAML(filename)) {
        console.log(`📄 Template file changed: ${path.join(dir, filename)}`)
        try {
          await concatYAML()
        } catch (error) {
          console.error('❌ Error rebuilding template:', error)
        }
      }
    })
  }
}

// Check if watch mode is enabled
const watchMode = process.argv.includes('--watch')

if (watchMode) {
  watchTemplates().catch(console.error)
} else {
  concatYAML().catch(console.error)
}
