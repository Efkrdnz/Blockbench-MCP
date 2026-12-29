const TENS = Array.from({ length: 309 }, (_, i) => Number(`1e${i}`));
const isBlank = (c: number) => c === 32 || c === 9 || c === 13;
const isDigit = (c: number) => c >= 48 && c <= 57;
const decoder = new TextDecoder();

/** Reads words and numbers straight from the bytes of a text file: strings for millions of lines would be slow. */
export class Scanner {
	at = 0;
	constructor(readonly bytes: Uint8Array) {}

	get done() {
		return this.at >= this.bytes.length;
	}
	/** To the next word in this line. A backslash at the end of a line joins it with the next one. */
	blanks() {
		const { bytes } = this;
		for (; ;) {
			while (isBlank(bytes[this.at])) this.at++;
			if (bytes[this.at] !== 92) return;
			let next = this.at + 1;
			if (bytes[next] === 13) next++;
			if (bytes[next] !== 10) return;
			this.at = next + 1;
		}
	}
	/** True at the end of the line, without going past it. */
	lineEnds(): boolean {
		this.blanks();
		return this.done || this.bytes[this.at] === 10;
	}
	nextLine() {
		const end = this.bytes.indexOf(10, this.at);
		this.at = end < 0 ? this.bytes.length : end + 1;
	}
	/** To the next word, over the ends of lines. */
	space() {
		while (!this.done && (isBlank(this.bytes[this.at]) || this.bytes[this.at] === 10)) this.at++;
	}
	/** Rest of the line without blanks around it. */
	line(): string {
		const from = this.at;
		this.nextLine();
		return decoder.decode(this.bytes.subarray(from, this.at)).trim();
	}
	word(): string {
		this.blanks();
		const from = this.at;
		this.skipWord();
		return decoder.decode(this.bytes.subarray(from, this.at));
	}
	private skipWord() {
		while (!this.done && !isBlank(this.bytes[this.at]) && this.bytes[this.at] !== 10) this.at++;
	}
	/** NaN when the next word is no number; that word is skipped. */
	number(): number {
		this.blanks();
		const { bytes } = this;
		let at = this.at, value = 0, digits = 0, power = 0, any = false;
		const minus = bytes[at] === 45;
		if (minus || bytes[at] === 43) at++;
		for (let point = false; ; at++) {
			const digit = bytes[at] - 48;
			if (digit >= 0 && digit <= 9) {
				any = true;
				// 17 digits are more than a double holds; the rest only moves the point.
				if (digits < 17) {
					value = value * 10 + digit;
					if (value) digits++;
					if (point) power--;
				} else if (!point) power++;
			} else if (digit === -2 && !point) point = true;
			else break;
		}
		if (!any) {
			this.skipWord();
			return NaN;
		}
		if ((bytes[at] | 32) === 101) {
			let to = at + 1, exponent = 0;
			const down = bytes[to] === 45;
			if (down || bytes[to] === 43) to++;
			if (isDigit(bytes[to])) {
				for (; isDigit(bytes[to]); to++) if (exponent < 1000) exponent = exponent * 10 + bytes[to] - 48;
				power += down ? -exponent : exponent;
				at = to;
			}
		}
		this.at = at;
		if (power) value = power < 0 ? value / (TENS[-power] ?? Infinity) : value * (TENS[power] ?? Infinity);
		return minus ? -value : value;
	}
}
