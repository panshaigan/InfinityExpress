import { modsByCodename } from '../catalogSources'
import {
  collectAuthorOptions,
  modSizeBounds,
  type AuthorOption,
  type SizeBounds,
} from './loadMods'

export { modsByCodename }

// Initial filter defaults. App derives live options from the working rows.
const parsedMods = modsByCodename

export const catalogSizeBounds: SizeBounds | null = modSizeBounds(parsedMods)

export const catalogAuthorOptions: AuthorOption[] = collectAuthorOptions(
  parsedMods,
  5,
)

export const catalogAuthorNames: string[] = catalogAuthorOptions.map((a) => a.name)

export const filterSeed = {
  authorOptions: catalogAuthorNames,
  sizeBounds: catalogSizeBounds,
}
