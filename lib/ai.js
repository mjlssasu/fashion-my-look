export async function inspectPhoto(photo, language) {

  return vision(
    `Check whether this photograph is technically
    suitable for an adult fashion virtual try-on.

    Do not judge modesty, fashion style or attractiveness.

    Accept non-explicit adult fashion photos,
    including short dresses, sheer fabrics,
    low-cut tops, swimwear and shorts.

    Do not require covered legs, opaque fabrics
    or everyday outerwear.

    Accept mirror selfies, seated poses and
    complex backgrounds when usable.

    Set complex=true when pose, lighting,
    transparency or background makes the
    garment transfer more challenging.

    Reject apparent minors, uncertain adulthood,
    explicit nudity, sexual activity,
    unusable blur, face-only images or photos
    where the relevant body area is obscured.

    Give a short neutral confirmation when accepted.
    Results are approximate visual previews.`,

    [photo],
    "photo_check",
    language
  );

}
