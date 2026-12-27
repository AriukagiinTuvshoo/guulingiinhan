'use client';

import { useRef, useState } from 'react';
import { X } from 'lucide-react';

const family = [
  ['Өвөө', 'Дорж', 'Өвөө минь эмээл урладаг хүн байлаа. Аавын анхны эмээлийг өөрийн гараар хийсэн гэдэг.'],
  ['Эмээ', 'Дулмаа', 'Эмээ надад дээлийн товч зангидахыг заасан юм. Оёдлынх нь хайрцгийг би одоо ч хадгалдаг.'],
  ['Аав', 'Бат', 'Аав Дорж өвөөгийн отгон хүү. Биднийг бага байхад зун бүр өвөөгийн нутаг руу авч явдаг байлаа.'],
  ['Ээж', 'Оюун', 'Ээж сумын сургуульд багшилдаг байлаа. Гэрийнхээ бүх зургийн ард он сар, хүний нэрийг бичиж үлдээсэн нь бидэнд их хэрэг болсон.'],
  ['Ах', 'Тэнүүн', 'Ах бид хоёр голын эрэг дээр анх морь унаж сурсан. Тэр өдрийн зураг манай цомгийн эхний хуудсанд бий.'],
  ['Би', 'Номин', 'Би эмээгийнхээ ярьсан түүхийг тэмдэглэж эхэлсэн юм. Одоо ах бид хоёр хамтдаа гэр бүлийнхээ цомгийг цахим болгож байна.'],
];

export default function FamilyPreview() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, select] = useState(0);
  return (
    <>
      <button className="family-open" onClick={() => dialog.current?.showModal()} aria-haspopup="dialog">
        <span aria-hidden="true"><i /><i /><i /></span>Жишээ үзэх
      </button>
      <dialog ref={dialog} className="family-dialog" aria-labelledby="family-title">
        <button className="family-close" aria-label="Хаах" onClick={() => dialog.current?.close()}><X /></button>
        <h2 id="family-title">Номингийн ургийн мод</h2>
        <p>Зохиомол жишээ · Хөрөг сонгож дурсамж уншаарай</p>
        {[0, 2, 4].map(start => (
          <div className="family-row" key={start}>
            {family.slice(start, start + 2).map(([role, name], offset) => (
              <button key={name} aria-pressed={selected === start + offset} onClick={() => select(start + offset)}>
                <i className={'face-' + (start + offset)} />{role} · {name}
              </button>
            ))}
          </div>
        ))}
        <blockquote aria-live="polite">{family[selected][2]}</blockquote>
      </dialog>
    </>
  );
}
