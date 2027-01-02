/**
 * An event stream cut into its events, by the rules every client reads it with: a line ends at
 * CR LF, at LF or at CR, an event at an empty line, and a byte order mark may come first. Each
 * event comes with its own bytes, so what is passed on is what came in, wherever the network cut it.
 */
export interface StreamEvent {
  raw: Buffer;
  /** Its `data:` lines, joined. */
  data: string;
}

const LINE_END = /\r\n|\n|\r/;
/**
 * The end of a line and an empty line after it. A CR is a line end of its own only when no LF
 * follows, so one that ends what has come in waits for the next byte.
 */
const EVENT_END = /(?:\r\n|\n|\r(?!\n))(?:\r\n|\n|\r(?=[^]))/g;

const eventOf = (raw: Buffer, first: boolean): StreamEvent => ({
  raw, data: (first ? raw.toString().replace(/^\uFEFF/, '') : raw.toString()).split(LINE_END).filter((line) => line.startsWith('data:')).map((line) => line.slice(5)).join('\n'),
});

export class EventStream {
  private held: Buffer[] = [];
  private first = true;
  /** How much has come in of an event that is not complete. */
  heldBytes = 0;
  /** The last three bytes held: the most of an event's end that can have come in without being one. */
  private tail: Buffer = Buffer.alloc(0);

  /** Takes in bytes and returns the events that are complete with them. */
  push(bytes: Uint8Array): StreamEvent[] {
    const seam = Buffer.concat([this.tail, bytes]);
    this.held.push(Buffer.from(bytes));
    this.heldBytes += bytes.length;
    this.tail = seam.subarray(-3);
    // An event of many megabytes, a picture say, comes in thousands of pieces: only the new one is looked through.
    if (seam.toString('latin1').search(EVENT_END) < 0) return [];
    const all = Buffer.concat(this.held);
    const events: StreamEvent[] = [];
    let from = 0;
    // A character a byte, so a place in the text is a place in the bytes.
    for (const end of all.toString('latin1').matchAll(EVENT_END)) {
      const to = end.index + end[0].length;
      events.push(eventOf(all.subarray(from, to), this.first));
      this.first = false;
      from = to;
    }
    this.hold(all.subarray(from));
    return events;
  }

  /** Hands over what is held as it is, less its last `keep` bytes: the stream is over, or the event too long to wait for. */
  take(keep = 0): StreamEvent {
    const all = Buffer.concat(this.held);
    const last = eventOf(all.subarray(0, all.length - keep), this.first);
    this.first = false;
    this.hold(all.subarray(all.length - keep));
    return last;
  }

  private hold(rest: Buffer): void {
    this.held = [rest];
    this.heldBytes = rest.length;
    this.tail = rest.subarray(-3);
  }
}
