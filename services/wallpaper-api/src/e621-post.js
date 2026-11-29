import { validPostId } from './e621-policy.js';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nullableUrl = value => value == null || typeof value === 'string';

function rendition(media) {
  if (!object(media) || !nullableUrl(media.jpg) || !nullableUrl(media.webp)) throw new TypeError('Invalid e621 rendition');
  return { width: media.width, height: media.height, url: media.jpg || media.webp || null };
}

// Adapt e621's extended response once, for browser, chat and automation consumers.
// Hidden media keeps its null URLs; never construct a URL from a hash or filename.
export function normalizePost(post) {
  if (!object(post) || !validPostId(post.id) || !object(post.files) ||
      !object(post.files.meta) || typeof post.files.meta.ext !== 'string' ||
      !object(post.files.original) || !nullableUrl(post.files.original.url) ||
      !object(post.tags) || Object.values(post.tags).some(tags => !Array.isArray(tags) || tags.some(tag => typeof tag !== 'string'))) {
    throw new TypeError('Invalid e621 post');
  }
  const { files, ...metadata } = post;
  return {
    ...metadata,
    file: { ...files.meta, ...files.original },
    preview: rendition(files.preview),
    sample: rendition(files.sample),
  };
}
