// What some pages hold until they are first published from the editor: the words
// (and the menu) that were in the code before editors could change them. So the
// site and the editor start from the same thing, without a write to the database,
// and the first publish keeps it as the first old version. Shown to visitors too
// if the database can't be read.
import { startingMenu } from '../data/nav';
import { BLOCK_SPECS } from './blocks';

const STARTING: Record<string, { kind: string; body: object }> = {
  menu: { kind: 'menu', body: startingMenu },
  careers: { kind: 'careers', body: BLOCK_SPECS.careers.defaults },
  resources: { kind: 'resources', body: BLOCK_SPECS.resources.defaults },
};

/** The sections a page starts from; none for a page that has always been in the database. */
export function startingBlocks(page: string): { kind: string; body: string }[] {
  if (!Object.hasOwn(STARTING, page)) return [];
  const { kind, body } = STARTING[page];
  return [{ kind, body: JSON.stringify(body) }];
}
