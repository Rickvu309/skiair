import { answersFile, readBook, updateBook, type Book } from "./answers.ts"
import { SetupError } from "./config.ts"
import { shownPath } from "./files.ts"
import { readGold } from "./gold.ts"

export const roundBudget = 3

const goldRound = (goldFile: string, unit: string, root: string): number => readGold(goldFile, unit, root)?.round ?? 0

const checked = (book: Book, goldFile: string, root: string, since: number): Book => {
  if (book.round >= since) return book
  const answers = shownPath(root, answersFile(goldFile))
  const gold = shownPath(root, goldFile)
  throw new SetupError(
    `${answers} counts ${String(book.round)} judge rounds, but ${gold} was accepted after round ${String(since)}, so the answers were deleted or edited; restore them with \`git checkout -- ${answers}\`, or delete ${gold} to judge the unit from the start`,
  )
}

export const bookOf = (goldFile: string, unit: string, root: string): Book => checked(readBook(goldFile, unit, root), goldFile, root, goldRound(goldFile, unit, root))

export const roundsUsed = (book: Book, goldFile: string, unit: string, root: string): number => book.round - goldRound(goldFile, unit, root)

export type Taken = { readonly round: number; readonly used: number } | { readonly spent: number }

export const takeRound = (goldFile: string, unit: string, root: string): Taken => {
  let taken: Taken = { spent: roundBudget }
  updateBook(goldFile, unit, root, (book) => {
    const since = goldRound(goldFile, unit, root)
    const used = checked(book, goldFile, root, since).round - since
    if (used >= roundBudget) {
      taken = { spent: used }
      return undefined
    }
    taken = { round: book.round + 1, used: used + 1 }
    return { ...book, round: book.round + 1 }
  })
  return taken
}
