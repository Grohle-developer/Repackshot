// G18: what goes wrong around the graphics card, told apart: what the card (or its driver) did, an image it has no room for,
// and everything else, which says nothing of it. A file of its own: who asks does not load the tracer for it.

/** What was asked of the card failed on the card: its driver's error, or an image it computed wrongly. */
export class CardError extends Error {
  constructor(readonly why: unknown) {
    super(why instanceof Error ? why.message : String(why));
  }
}

/** The image and its passes do not fit in one of the card's buffers. Nothing is wrong with the card: a smaller image is its. */
export class ImageTooLarge extends Error {
  constructor(bytes: number) {
    super(`the image and its passes need a buffer of ${Math.ceil(bytes / 2 ** 20)} MB`);
  }
}

/** `asked`, with its failure as the card's. */
export const onCard = <T>(asked: Promise<T>): Promise<T> =>
  asked.catch((err: unknown) => {
    throw new CardError(err);
  });
