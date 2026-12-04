// The viewer's "request one" link asks the contact form to tick its CV option.
// The form may not have loaded yet, so the wish is kept until it has.

type Listener = () => void;

let waiting = false;
let listener: Listener | null = null;

export function askForCv(): void {
  if (listener) listener();
  else waiting = true;
}

/** The form listens; a wish made before it loaded is answered at once. */
export function onAskForCv(next: Listener): () => void {
  listener = next;
  if (waiting) {
    waiting = false;
    next();
  }
  return () => {
    if (listener === next) listener = null;
  };
}
