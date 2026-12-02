// Missing files in the import sheet: a model chosen without the files it names (its material library, its images)
// lists them under Missing files; Choose files… and Search a folder… read the model again with what the person points
// at, keeping the sheet's options, and say how many were found; Ignore stops asking and Import brings the model
// without them. Without the DOM: the sheet's state and the commands behind its buttons.

import { describe, expect, it } from 'vitest';
import { createInitialState, createStore } from '../src/core/store';
import { importFile } from '../src/io/import';
import { canLocateMissing, confirmImport, ignoreMissing, importFiles, locateMissing, missingFiles, setImportOptions } from '../src/ui/commands';
import type { AppServices, DialogsPort } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { STRINGS, t } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { texturedGlb, texturedObj } from '../tools/texture-fixtures.mjs';

/** The system's dialogs, answering with the files given for each kind of question; records what was asked. */
function fakeDialogs(answers: { files?: File[] | null; folder?: File[] | null }) {
  const asked: string[] = [];
  const dialogs = {
    openFiles: async (req: { title: string }) => {
      asked.push(`files:${req.title}`);
      return answers.files ?? null;
    },
    openFolderFiles: async (req: { title: string }) => {
      asked.push(`folder:${req.title}`);
      return answers.folder ?? null;
    },
    saveFile: async () => ({ kind: 'CANCELLED' as const }),
    openExternal: async () => {},
  } as unknown as DialogsPort;
  return { dialogs, asked };
}

function makeCtx(dialogs: DialogsPort | null = null): Ctx {
  const services = {
    viewport: null,
    dialogs,
    importFile: (file: File, options?: Parameters<typeof importFile>[1]) => importFile(file, options),
  } as unknown as AppServices;
  return { store: createStore(createInitialState()), ui: createUiStore(), services };
}

const fixture = () => {
  const { obj, mtl, images } = texturedObj();
  const imageFiles = Object.entries(images).map(([n, b]) => new File([b as Uint8Array<ArrayBuffer>], n));
  // The ambient map has no slot in our materials (it is reported, not kept): nothing asks for it.
  const needed = imageFiles.filter((i) => i.name !== 'ambient.png').map((i) => i.name);
  return { obj: new File([obj], 'quad.obj'), mtl: new File([mtl], 'quad.mtl'), images: imageFiles, needed };
};

/** A GLB with everything inside it: glTF declares metres, so nothing about it leaves a doubt. */
const sureGlb = (): File => new File([texturedGlb().glb as Uint8Array<ArrayBuffer>], 'box.glb');

describe('a model chosen alone lists the files it names', () => {
  it('lists the material library, and no note repeats it', async () => {
    const ctx = makeCtx();
    await importFiles(ctx, [fixture().obj]);
    const sheet = ctx.ui.get().importSheet!;
    expect(missingFiles(sheet)).toEqual(['quad.mtl']);
    expect(canLocateMissing(ctx)).toBe(true);
    expect(sheet.missingIgnored).toBeUndefined();
  });

  it('lists the images a library names when the images did not come', async () => {
    const ctx = makeCtx();
    const f = fixture();
    await importFiles(ctx, [f.obj, f.mtl]);
    const missing = missingFiles(ctx.ui.get().importSheet!);
    expect(missing.length).toBe(f.needed.length);
    expect([...missing].sort()).toEqual([...f.needed].sort());
  });

  it('lists nothing when everything came together', async () => {
    const ctx = makeCtx();
    const f = fixture();
    await importFiles(ctx, [f.obj, f.mtl, ...f.images]);
    expect(missingFiles(ctx.ui.get().importSheet!)).toEqual([]);
  });

  it('keeps the sheet open for a model with missing files even when imports are only asked about when unsure', async () => {
    // The reader as it answers for a glTF whose image is not beside it (a .gltf naming a file; three's loader would
    // fetch it, which Node cannot): the sure GLB, with or without one texture it could not find.
    const reading = (missing: boolean) => {
      const ctx = makeCtx();
      ctx.services.importFile = async (file, options) => {
        const read = await importFile(file, options);
        if (!missing) return read;
        const lost = { name: 'wood.png', id: '', bytes: null, width: 0, height: 0, materials: [], dropped: 'missing' as const };
        return { ...read, textures: [...(read.textures ?? []), lost] };
      };
      ctx.ui.set({ settings: { ...ctx.ui.get().settings, 'import.sheet': 'UNSURE' } });
      return ctx;
    };
    const sure = reading(false);
    await importFiles(sure, [sureGlb()]);
    expect(sure.ui.get().importSheet).toBeNull();
    expect(sure.store.get().scene.roots.length).toBeGreaterThan(0);
    const lacking = reading(true);
    await importFiles(lacking, [sureGlb()]);
    expect(missingFiles(lacking.ui.get().importSheet!)).toEqual(['wood.png']);
    expect(lacking.store.get().scene.roots).toEqual([]);
  });
});

describe('finding them', () => {
  it('Choose files… reads the model again with them, keeps the options and says how many were found', async () => {
    const f = fixture();
    const { dialogs, asked } = fakeDialogs({ files: [f.mtl] });
    const ctx = makeCtx(dialogs);
    await importFiles(ctx, [f.obj]);
    setImportOptions(ctx, { units: 'in', flipNormals: true });
    const before = ctx.ui.get().importSheet!;
    await locateMissing(ctx, 'files');
    expect(asked).toEqual([`files:${t('import.missing.filesTitle')}`]);
    const after = ctx.ui.get().importSheet!;
    expect(after.id).toBe(before.id);
    expect(after.rev).toBe((before.rev ?? 0) + 1);
    expect(after.payload).not.toBe(before.payload);
    expect(after.options).toEqual(before.options);
    expect(ctx.ui.get().toasts.at(-1)?.text).toBe(t('import.missing.found', { found: 1, total: 1 }));
    // The library came; the images it names are what is missing now.
    expect([...missingFiles(after)].sort()).toEqual([...f.needed].sort());
  });

  it('Search a folder… takes what the folder holds by name, whatever the case, and leaves other files alone', async () => {
    const f = fixture();
    const upper = f.images.map((i) => new File([i], i.name.toUpperCase()));
    const { dialogs, asked } = fakeDialogs({ folder: [new File(['x'], 'readme.txt'), ...upper] });
    const ctx = makeCtx(dialogs);
    await importFiles(ctx, [f.obj, f.mtl]);
    await locateMissing(ctx, 'folder');
    expect(asked).toEqual([`folder:${t('import.missing.folderTitle')}`]);
    expect(missingFiles(ctx.ui.get().importSheet!)).toEqual([]);
    expect(ctx.ui.get().toasts.at(-1)?.text).toBe(t('import.missing.found', { found: f.needed.length, total: f.needed.length }));
    // Import brings the images it found into the project.
    confirmImport(ctx);
    const paint = Object.values(ctx.store.get().materials).find((m) => m.name === 'Paint')!;
    expect(paint.textures.color?.image.name.toLowerCase()).toBe('paint colour.png');
  });

  it('one folder search finds the library and the images it names at once', async () => {
    const f = fixture();
    const { dialogs } = fakeDialogs({ folder: [f.mtl, ...f.images] });
    const ctx = makeCtx(dialogs);
    await importFiles(ctx, [f.obj]);
    await locateMissing(ctx, 'folder');
    expect(missingFiles(ctx.ui.get().importSheet!)).toEqual([]);
    // The count is of the files missing before the search: the library.
    expect(ctx.ui.get().toasts.at(-1)?.text).toBe(t('import.missing.found', { found: 1, total: 1 }));
  });

  it('a search that finds nothing says so and leaves the sheet as it was; a cancelled one says nothing', async () => {
    const f = fixture();
    const { dialogs } = fakeDialogs({ files: [new File(['x'], 'other.mtl')] });
    const ctx = makeCtx(dialogs);
    await importFiles(ctx, [f.obj]);
    const before = ctx.ui.get().importSheet!;
    await locateMissing(ctx, 'files');
    expect(missingFiles(ctx.ui.get().importSheet!)).toEqual(['quad.mtl']);
    expect(ctx.ui.get().toasts.at(-1)?.text).toBe(t('import.missing.found', { found: 0, total: 1 }));
    const toasts = ctx.ui.get().toasts.length;
    await locateMissing(ctx, 'folder');
    expect(ctx.ui.get().toasts.length).toBe(toasts);
    expect(ctx.ui.get().importSheet!.id).toBe(before.id);
  });

  it('a folder needs the desktop: in the browser there is nothing to search', async () => {
    const ctx = makeCtx(null);
    await importFiles(ctx, [fixture().obj]);
    const before = ctx.ui.get().importSheet!;
    await locateMissing(ctx, 'folder');
    expect(ctx.ui.get().importSheet).toBe(before);
  });
});

describe('going on without them', () => {
  it('Ignore stops asking and Import brings the model without them', async () => {
    const ctx = makeCtx();
    await importFiles(ctx, [fixture().obj]);
    ignoreMissing(ctx);
    expect(ctx.ui.get().importSheet!.missingIgnored).toBe(true);
    confirmImport(ctx);
    expect(ctx.ui.get().importSheet).toBeNull();
    expect(ctx.store.get().scene.roots.length).toBeGreaterThan(0);
  });

  it('every string of the section exists in English and in Spanish', () => {
    for (const k of ['title', 'hint', 'files', 'folder', 'ignore', 'filesTitle', 'folderTitle', 'filter', 'found'] as const) {
      const key = `import.missing.${k}` as keyof typeof STRINGS.en;
      expect(STRINGS.en[key], key).toBeTruthy();
      expect(STRINGS.es[key], key).toBeTruthy();
    }
  });
});
