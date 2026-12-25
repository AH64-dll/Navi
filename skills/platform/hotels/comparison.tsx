import { HotelComparison } from './hotel-comparison';
import { type HotelRate, type HotelMapData } from './hotel-model';
import hotels from './hotels.json';
import media from './hotel-media.json';
import { hotelImages, hotelMapImage } from './hotel-assets';
// Built once: the map keeps its camera across re-renders of a page that composes this section.
const prepared = media.map as Omit<HotelMapData, 'image'> | null;
const map = prepared && hotelMapImage && media.coordinateSignature === hotels.coordinateSignature ? { ...prepared, image: hotelMapImage } : null;
export function App() {
    return <HotelComparison as={hotels.preserve_page ? 'section' : 'main'} rates={hotels.options as HotelRate[]} map={map} images={hotelImages} presentation={hotels.presentation} />;
}
