// What a host has told a copy of the engine's values that it keeps elsewhere, such as the painting thread's view of a
// workbook computed in a worker. The copy holds a text's id, a formula's shape id and an error's code, as the cells
// do, so `Engine.give` names here the text behind each id it copies, and `take` hands over the ones the copy does not
// hold yet. The texts of one take travel as one string cut by offsets, so a million of them cross threads as one.

// The texts told anew: `text` from `ends[i - 1]`, or from 0, up to `ends[i]` is the text of `ids[i]`.
export type Tell = { readonly ids: Int32Array; readonly ends: Int32Array; readonly text: string };

// `kept` lists the shapes told that this build cannot evaluate. A list is cut where its string would grow too long.
export type News = {
    readonly texts: readonly Tell[];
    readonly shapes: readonly Tell[];
    readonly kept: readonly number[];
    readonly errors: readonly (readonly [code: number, text: string])[];
};

// The characters one string of a take holds at most, far below the longest string a browser makes.
const MOST_CHARACTERS = 2 ** 27;

class TextList {
    // The text each id was last told with.
    private readonly told: string[] = [];
    private readonly tells: Tell[] = [];
    private ids: number[] = [];
    private ends: number[] = [];
    private parts: string[] = [];
    private characters = 0;

    // True when the copy does not hold the text under the id yet.
    public tell(id: number, text: string): boolean {
        if (this.told[id] === text) return false;
        this.told[id] = text;
        if (this.characters + text.length > MOST_CHARACTERS && this.ids.length > 0) this.cut();
        this.characters += text.length;
        this.ids.push(id);
        this.ends.push(this.characters);
        this.parts.push(text);
        return true;
    }

    public take(): Tell[] {
        if (this.ids.length > 0) this.cut();
        return this.tells.splice(0);
    }

    private cut(): void {
        this.tells.push({
            ids: Int32Array.from(this.ids),
            ends: Int32Array.from(this.ends),
            text: this.parts.join(''),
        });
        this.ids = [];
        this.ends = [];
        this.parts = [];
        this.characters = 0;
    }
}

export class Telling {
    private readonly texts = new TextList();
    private readonly shapes = new TextList();
    private readonly errors: string[] = [];
    private kept: number[] = [];
    private carried: [code: number, text: string][] = [];

    public text(id: number, text: string): void {
        this.texts.tell(id, text);
    }

    public shape(id: number, text: string, kept: boolean): void {
        if (this.shapes.tell(id, text) && kept) this.kept.push(id);
    }

    public error(code: number, text: string): void {
        if (this.errors[code] === text) return;
        this.errors[code] = text;
        this.carried.push([code, text]);
    }

    // What the copy is to be told since the last take, which the host posts with the cells it gave.
    public take(): News {
        const news = { texts: this.texts.take(), shapes: this.shapes.take(), kept: this.kept, errors: this.carried };
        this.kept = [];
        this.carried = [];
        return news;
    }
}
